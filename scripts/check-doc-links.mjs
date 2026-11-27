import {readFile, readdir, stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function withoutFences(markdown) {
  let fence;
  return markdown.split('\n').map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && marker) {fence = marker; return '';}
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      return '';
    }
    return line;
  }).join('\n');
}

export function markdownLinks(markdown) {
  const text = withoutFences(markdown).replace(/(`+)[^\n]*?\1/g, match => ' '.repeat(match.length));
  const links = [];
  for (const match of text.matchAll(/\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+["'][^\n]*?["'])?\s*\)|^ {0,3}\[[^\]\n]+\]:\s*(<[^>\n]+>|\S+)/gm)) {
    const raw = match[1] || match[2];
    links.push({target: raw.startsWith('<') ? raw.slice(1, -1) : raw, line: text.slice(0, match.index).split('\n').length});
  }
  return links;
}

function headingIds(markdown) {
  const ids = new Set();
  const counts = new Map();
  for (const match of withoutFences(markdown).matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const title = match[1].replace(/!?(?:\[([^\]]+)\])\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '');
    const slug = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '').trim().replace(/ /g, '-');
    const count = counts.get(slug) || 0;
    counts.set(slug, count + 1);
    ids.add(count ? `${slug}-${count}` : slug);
  }
  for (const match of markdown.matchAll(/<(?:a|[a-z]+)\b[^>]*\b(?:id|name)=["']([^"']+)["']/gi)) ids.add(match[1]);
  return ids;
}

async function markdownFiles(directory) {
  const result = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await markdownFiles(filename));
    else if (entry.isFile() && entry.name.endsWith('.md')) result.push(filename);
  }
  return result;
}

export async function checkDocumentationLinks(root = defaultRoot) {
  const files = [path.join(root, 'README.md'), ...await markdownFiles(path.join(root, 'docs'))].sort();
  const problems = [];
  let checked = 0;
  for (const filename of files) {
    const text = await readFile(filename, 'utf8');
    for (const link of markdownLinks(text)) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(link.target)) continue;
      checked++;
      try {
        const hashAt = link.target.indexOf('#');
        const filePart = (hashAt < 0 ? link.target : link.target.slice(0, hashAt)).split('?')[0];
        const fragment = hashAt < 0 ? '' : decodeURIComponent(link.target.slice(hashAt + 1));
        const target = filePart ? path.resolve(path.dirname(filename), decodeURIComponent(filePart)) : filename;
        const relative = path.relative(root, target);
        if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('本地链接越出仓库');
        const info = await stat(target);
        if (fragment && info.isFile() && target.endsWith('.md') && !headingIds(await readFile(target, 'utf8')).has(fragment)) throw new Error(`Markdown 标题锚点不存在：${fragment}`);
      } catch (error) {
        problems.push({file: path.relative(root, filename), line: link.line, target: link.target, message: error.code === 'ENOENT' ? '目标不存在' : error.message});
      }
    }
  }
  return {files: files.length, checked, problems};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await checkDocumentationLinks();
  for (const problem of result.problems) console.error(`${problem.file}:${problem.line} ${problem.target} — ${problem.message}`);
  console.log(`Documentation links: ${result.checked} local links in ${result.files} files; ${result.problems.length} problems.`);
  if (result.problems.length) process.exitCode = 1;
}
