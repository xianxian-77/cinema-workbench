import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import sharp from "sharp";

const directory = path.dirname(fileURLToPath(import.meta.url));
const svg = await readFile(path.join(directory, "icon.svg"));
const iconset = path.join(directory, "icon.iconset");
await mkdir(iconset, { recursive: true });
await sharp(svg).png().toFile(path.join(directory, "icon.png"));
for (const baseSize of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const filename = `icon_${baseSize}x${baseSize}${scale === 2 ? "@2x" : ""}.png`;
    await sharp(svg)
      .resize(baseSize * scale, baseSize * scale)
      .png()
      .toFile(path.join(iconset, filename));
  }
}
execFileSync("/usr/bin/iconutil", [
  "-c",
  "icns",
  iconset,
  "-o",
  path.join(directory, "icon.icns"),
]);
process.stdout.write("Generated icon.svg, icon.png and icon.icns.\n");
