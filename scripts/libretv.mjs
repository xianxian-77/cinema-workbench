import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const version = "2.21.1";
const archiveName = `libretv-${version}-standalone.tar.gz`;
const expectedHash =
  "df9b240c0fdbb8470aaccccc5435f74820d6bea6f4d905b2c83d1e6dd0973786";
const downloadUrl = `https://github.com/LibreSpark/LibreTV/releases/download/v${version}/${archiveName}`;
const releaseDir = path.join(root, "resources", "libretv");
const downloads = path.join(root, "work", "downloads");
const settingsPath = path.join(root, "work", "libretv-local.json");

function command(program, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      ...options,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(output)
        : reject(new Error(output.slice(-3000) || `${program} exited ${code}`)),
    );
  });
}

async function exists(filename) {
  try {
    await access(filename);
    return true;
  } catch {
    return false;
  }
}

async function setup() {
  const manifest = await readFile(path.join(releaseDir, "studio-manifest.json"), "utf8").then(JSON.parse).catch(() => null);
  if (manifest?.sha256 === expectedHash && await exists(path.join(releaseDir, "server.js"))) {
    console.log(`LibreTV 已存在：${releaseDir}`);
    return;
  }
  await mkdir(downloads, { recursive: true });
  const archive = path.join(downloads, archiveName);
  if (await exists(archive)) {
    const cachedHash = createHash("sha256").update(await readFile(archive)).digest("hex");
    if (cachedHash !== expectedHash) {
      await rename(archive, `${archive}.invalid-${Date.now()}`);
      console.log("旧下载不完整，已保留并重新下载官方发布包。");
    }
  }
  if (!(await exists(archive))) {
    console.log(`下载官方 LibreTV v${version}…`);
    await command("/usr/bin/curl", [
      "-fSL",
      "--http1.1",
      "--ipv4",
      "--connect-timeout",
      "20",
      "--max-time",
      "600",
      "--retry",
      "2",
      downloadUrl,
      "-o",
      archive + ".part",
    ]);
    const downloadedHash = createHash("sha256").update(await readFile(archive + ".part")).digest("hex");
    if (downloadedHash !== expectedHash) throw new Error("LibreTV 发布包 SHA256 校验失败；未解压、未运行。");
    await rename(archive + ".part", archive);
  }
  const actualHash = createHash("sha256")
    .update(await readFile(archive))
    .digest("hex");
  if (actualHash !== expectedHash)
    throw new Error("LibreTV 发布包 SHA256 校验失败；未解压、未运行。");
  const python = (await exists(
    path.join(root, "resources/runtime/python/bin/python3"),
  ))
    ? path.join(root, "resources/runtime/python/bin/python3")
    : "/usr/bin/python3";
  await mkdir(releaseDir, { recursive: true });
  const validation = [
    "import sys,tarfile,pathlib",
    "archive,destination=sys.argv[1:]",
    "base=pathlib.Path(destination).resolve()",
    'with tarfile.open(archive,"r:gz") as source:',
    " members=source.getmembers()",
    " for member in members:",
    "  name=pathlib.PurePosixPath(member.name)",
    '  if name.is_absolute() or ".." in name.parts: raise ValueError("Unsafe archive path")',
    '  if not (member.isfile() or member.isdir()): raise ValueError("Archive contains unsupported link or special file")',
    " source.extractall(base)",
    'print("Validated and extracted",len(members),"ordinary archive entries")',
  ].join("\n");
  console.log(
    (await command(python, ["-c", validation, archive, releaseDir])).trim(),
  );
  if (!(await exists(path.join(releaseDir, "server.js")))) {
    throw new Error(
      "官方发布包结构发生变化，缺少根目录 server.js；请检查发布包。",
    );
  }
  await writeFile(
    path.join(releaseDir, "studio-manifest.json"),
    JSON.stringify(
      { version, url: downloadUrl, sha256: expectedHash },
      null,
      2,
    ) + "\n",
  );
  console.log(`LibreTV 已校验并准备就绪：${releaseDir}`);
}

async function settings() {
  try {
    return JSON.parse(await readFile(settingsPath, "utf8"));
  } catch {}
  const value = { password: randomBytes(12).toString("base64url"), port: 8787 };
  await mkdir(path.dirname(settingsPath), { recursive: true });
  await writeFile(settingsPath, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  await chmod(settingsPath, 0o600);
  return value;
}

async function start() {
  await setup();
  const local = await settings();
  const child = spawn(process.execPath, [path.join(releaseDir, "server.js")], {
    cwd: releaseDir,
    env: {
      ...process.env,
      HOSTNAME: "127.0.0.1",
      PORT: String(local.port),
      PASSWORD: local.password,
      ELECTRON_RUN_AS_NODE: "1",
    },
    stdio: "inherit",
  });
  console.log(`源筑映画本地影片检索：http://127.0.0.1:${local.port}`);
  console.log(`访问密码保存在本机文件：${settingsPath}`);
  const stop = (signal) => {
    if (!child.killed) child.kill(signal);
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  child.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on("exit", (code) => {
    process.exitCode = code || 0;
  });
}

const action = process.argv[2] || "status";
if (action === "setup") await setup();
else if (action === "start") await start();
else if (action === "status") {
  const ready = await exists(path.join(releaseDir, "server.js"));
  console.log(
    JSON.stringify(
      { ready, version, root: releaseDir, url: "http://127.0.0.1:8787" },
      null,
      2,
    ),
  );
} else throw new Error("用法：node scripts/libretv.mjs setup|start|status");
