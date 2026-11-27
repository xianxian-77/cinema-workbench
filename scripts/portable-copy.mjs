import {cp, lstat, readdir, realpath, symlink, unlink} from 'node:fs/promises';
import path from 'node:path';

const inside = (root, target) => target === root || target.startsWith(root + path.sep);

export async function copyPortableTree(source, destination, ancestors = new Set()) {
  const base = await realpath(source);
  if (ancestors.has(base)) throw new Error('运行依赖含循环外部符号链接');
  const visited = new Set([...ancestors, base]);
  await cp(base, destination, {recursive:true, dereference:false, verbatimSymlinks:true, preserveTimestamps:true, errorOnExist:true, force:false});
  async function visit(relative) {
    const input = path.join(base, relative);
    const output = path.join(destination, relative);
    const info = await lstat(input);
    if (info.isSymbolicLink()) {
      const resolved = await realpath(input);
      await unlink(output);
      if (inside(base, resolved)) {
        const target = path.join(destination, path.relative(base, resolved));
        await symlink(path.relative(path.dirname(output), target) || '.', output);
      } else {
        await copyPortableTree(resolved, output, visited);
      }
    } else if (info.isDirectory()) {
      for (const entry of await readdir(input)) await visit(path.join(relative, entry));
    }
  }
  await visit('');
}

export async function assertElectronFrameworkLinks(electronDist, appRoot) {
  const relative = path.join('Contents', 'Frameworks', 'Electron Framework.framework');
  const source = await realpath(path.join(electronDist, 'Electron.app', relative));
  const destination = await realpath(path.join(appRoot, relative));
  if (!(await lstat(path.join(source, 'Versions/Current'))).isSymbolicLink()) throw new Error('Electron Framework 暂存目录已展开 Versions/Current');
  async function visit(directory) {
    for (const entry of await readdir(path.join(source, directory), {withFileTypes:true})) {
      const name = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const output = path.join(destination, name);
        if (!(await lstat(output)).isSymbolicLink()) throw new Error(`Electron Framework 链接被展开：${name}`);
        const expected = path.join(destination, path.relative(source, await realpath(path.join(source, name))));
        if (await realpath(output) !== await realpath(expected)) throw new Error(`Electron Framework 链接目标不一致：${name}`);
      } else if (entry.isDirectory()) await visit(name);
    }
  }
  await visit('');
}
