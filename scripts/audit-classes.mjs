// 扫描 CSS 类名与 TSX/HTML 引用，找出疑似死规则。
// 用法: node scripts/audit-classes.mjs [--raw]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, extname } from "node:path";

const root = decodeURIComponent(new URL("../src/", import.meta.url).pathname);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(root);
const cssFiles = files.filter((f) => extname(f) === ".css");
const codeFiles = files.filter((f) => [".tsx", ".ts", ".html"].includes(extname(f)));

const codeText = codeFiles.map((f) => readFileSync(f, "utf8")).join("\n");
const wordCache = new Map();
function used(className) {
  if (wordCache.has(className)) return wordCache.get(className);
  const re = new RegExp(`(^|[^a-zA-Z0-9_-])${className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-zA-Z0-9_-]|$)`);
  const hit = re.test(codeText);
  wordCache.set(className, hit);
  return hit;
}

const results = [];
for (const f of cssFiles) {
  const text = readFileSync(f, "utf8");
  const lines = text.split("\n");
  let block = null;
  const entries = [];
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!block && t.endsWith("{") && !t.startsWith("@") && !t.startsWith("/*") && !t.startsWith("*")) {
      block = { header: t, start: i + 1 };
    } else if (block && t === "}") {
      entries.push({ ...block, end: i + 1 });
      block = null;
    } else if (block && t && !t.startsWith("/*") && !t.startsWith("*")) {
      block.header += " " + t.replace(/\s*\{$/, "");
    }
  });
  for (const e of entries) {
    const selector = e.header.split("{")[0];
    const classes = [];
    const re = /(^|[^0-9a-zA-Z_-])\.(-?[_a-zA-Z][_a-zA-Z0-9-]*)/g;
    let m;
    while ((m = re.exec(selector))) classes.push(m[2]);
    const dead = [...new Set(classes)].filter((c) => !used(c));
    if (dead.length) results.push({ file: f.replace(root, ""), line: e.start, header: selector.trim(), dead });
  }
}

for (const r of results) {
  console.log(`${r.file}:${r.line}  ${r.header}   -> 无引用: ${r.dead.join(", ")}`);
}
console.log(`\n共 ${results.length} 条疑似死规则`);
