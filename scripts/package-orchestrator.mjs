import {spawn} from 'node:child_process';
import {readdir, realpath, rename, rm, cp, mkdir, lstat, mkdtemp, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {copyPortableTree, assertElectronFrameworkLinks} from './portable-copy.mjs';
import {assertPortableTree} from './test-package-resources.mjs';
import {acquireProcessLock} from './build-contract.mjs';

export function execute(command, arguments_, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, arguments_, options);
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`执行失败（${code ?? 'signal'}）：${path.basename(command)}`)));
  });
}

export function packageOutput(root, configuration) {
  const output = path.resolve(root, configuration.directories?.output || 'dist');
  const name = configuration.productName;
  if (typeof name !== 'string' || !name || path.basename(name) !== name) throw new Error('安装包须配置明确的 productName');
  return {application: path.join(output, 'mac-arm64', `${name}.app`), executableName: configuration.executableName || name};
}

async function findLinks(directory) {
  const result = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const filename = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) result.push(filename);
    else if (entry.isDirectory()) result.push(...await findLinks(filename));
  }
  return result;
}

export async function packageMac({root, configuration, resources = path.join(root, 'resources'), builder, verifyNative, buildDirectory = 'dist'}) {
  const release = await acquireProcessLock(path.join(root, '.tmp', `build-${buildDirectory}.lock`));
  let releasePackage;
  let backupRoot;
  const materialized = [];
  try {
    releasePackage = await acquireProcessLock(path.join(root, '.tmp', 'package.lock'));
    backupRoot = await mkdtemp(path.join(os.tmpdir(), 'skill-studio-package-'));
    const materialize = async (link, dereference = true) => {
      const source = await realpath(link);
      const backup = path.join(backupRoot, String(materialized.length));
      await rename(link, backup);
      materialized.push({link, backup});
      await cp(source, link, {recursive: true, dereference, verbatimSymlinks: !dereference, preserveTimestamps: true});
    };
    const modules = path.join(root, 'node_modules');
    if ((await lstat(modules)).isSymbolicLink()) await materialize(modules, false);
    for (const link of await findLinks(resources)) await materialize(link);
    const electronDist = path.join(backupRoot, 'electron-dist');
    await copyPortableTree(path.resolve(root, configuration.electronDist || 'node_modules/electron/dist'), electronDist);
    await assertPortableTree(electronDist);
    const effective = {...configuration, electronDist, extends: null};
    const configFile = path.join(backupRoot, 'electron-builder.json');
    await writeFile(configFile, JSON.stringify(effective, null, 2));
    const output = packageOutput(root, effective);
    if (builder) await builder({root, configuration: effective, configFile, ...output});
    else await execute(path.join(root, 'node_modules/.bin/electron-builder'), ['--mac', '--arm64', '--publish', 'never', '--config', configFile], {cwd: root, stdio: 'inherit', env: process.env});
    await assertPortableTree(output.application);
    await assertElectronFrameworkLinks(electronDist, output.application);
    if (verifyNative) await verifyNative(output);
    else await execute(path.join(output.application, 'Contents/MacOS', output.executableName), ['-e', 'require(process.argv[1]);', path.join(output.application, 'Contents/Resources/app.asar/node_modules/sharp')], {cwd: root, stdio: 'inherit', env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}});
    return output;
  } finally {
    try {
      for (const item of materialized.reverse()) {
        await rm(item.link, {recursive: true, force: true});
        await rename(item.backup, item.link);
      }
      if (backupRoot) await rm(backupRoot, {recursive: true, force: true});
    } finally {
      try {if (releasePackage) await releasePackage();}
      finally {await release();}
    }
  }
}
