import {spawn} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {releaseConfiguration} from './release-config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const configuration = releaseConfiguration(metadata, process.env);
if (process.argv.includes('--check')) {
  console.log('正式发行配置检查通过；证书有效性、公证及另一台 Mac 验收尚未执行。');
} else {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('正式发行包须在 Apple Silicon Mac 构建');
  const run = (command, arguments_) => new Promise((resolve, reject) => {
    const child = spawn(command, arguments_, {cwd: root, stdio: 'inherit', env: process.env});
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('正式发行步骤失败，未发布安装包')));
  });
  for (const step of ['libretv:setup', 'runtime', 'openfilm:prepare', 'typecheck', 'test']) await run('npm', ['run', step]);
  await run(process.execPath, [path.join(root, 'scripts/build.mjs'), '--release']);
  const configurationPath = path.join(root, '.tmp', `release-config-${process.pid}.json`);
  await mkdir(path.dirname(configurationPath), {recursive: true});
  await writeFile(configurationPath, JSON.stringify(configuration, null, 2), {mode: 0o600});
  await run(process.execPath, [path.join(root, 'scripts/package-macos.mjs'), '--config', configurationPath]);
  console.log('已完成签名和公证打包；请在另一台 Mac 验证后再分发。未上传发布。');
}
