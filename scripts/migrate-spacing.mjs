/*
 * 把 padding / margin / gap 的裸 px 收敛到 --sp-* 刻度。
 * 只处理这三个属性，其它属性（宽高、定位、字号）保持原样。
 * 负值、0、百分比、calc() 内的负偏移不处理。
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, extname } from "node:path";

const root = decodeURIComponent(new URL("../src/renderer/", import.meta.url).pathname);

const TOKENS = {
  "1px": "--sp-0-25",
  "2px": "--sp-0-5",
  "3px": "--sp-0-75",
  "4px": "--sp-1",
  "5px": "--sp-1-25",
  "6px": "--sp-1-5",
  "7px": "--sp-1-75",
  "8px": "--sp-2",
  "9px": "--sp-2-25",
  "10px": "--sp-2-5",
  "12px": "--sp-3",
  "13px": "--sp-3-25",
  "14px": "--sp-3-5",
  "16px": "--sp-4",
  "20px": "--sp-5",
  "24px": "--sp-6",
  "32px": "--sp-7",
  "40px": "--sp-8",
  "56px": "--sp-9",
  "72px": "--sp-10",
};

const PROPS = /(^|[;{\s])(padding|padding-top|padding-right|padding-bottom|padding-left|padding-block|padding-inline|margin|margin-top|margin-right|margin-bottom|margin-left|margin-block|margin-inline|gap|row-gap|column-gap)\s*:\s*([^;{}]+)/g;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (extname(p) === ".css") out.push(p);
  }
  return out;
}

const changed = [];
for (const file of walk(root)) {
  const original = readFileSync(file, "utf8");
  let touched = false;
  const next = original.replace(PROPS, (match, lead, prop, value) => {
    if (value.includes("var(")) return match;
    // 负偏移（负 margin）保持原样，它们用于精确抵消边框。
    const replaced = value.replace(/(?<![\w.-])(\d+)px/g, (px, num) => {
      const token = TOKENS[px];
      if (!token) return px;
      touched = true;
      return `var(${token})`;
    });
    if (replaced === value) return match;
    return `${lead}${prop}: ${replaced}`;
  });
  if (touched) {
    writeFileSync(file, next);
    changed.push(file.replace(root, ""));
  }
}
console.log(`处理文件 ${changed.length} 个：\n${changed.join("\n")}`);
