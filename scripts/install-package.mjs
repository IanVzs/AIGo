/**
 * make install 的跨平台实现：找出最新构建产物并安装到本机。
 * Windows: MSI -> msiexec /qn；NSIS .exe -> /S
 * macOS:   打开最新 DMG 交给用户拖拽安装
 * Linux:   dnf/apt 安装最新 RPM/DEB（无 sudo 时退回 rpm/dpkg）
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs, detectPlatform } from "./cli.mjs";

const args = parseArgs();
const platform = args.platform || process.env.PLATFORM || detectPlatform();
const bundleDir = path.join("src-tauri", "target", "release", "bundle");
const confPath = args.conf || process.env.TAURI_CONF || "src-tauri/tauri.conf.json";

function newest(specs) {
  const files = [];
  for (const [subdir, ext] of specs) {
    const dir = path.join(bundleDir, subdir);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.toLowerCase().endsWith(ext)) files.push(path.join(dir, name));
    }
  }
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files[0] ? path.resolve(files[0]) : null;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error) {
    console.error(r.error.message);
    process.exit(1);
  }
  process.exit(r.status === null ? 1 : r.status);
}

function asRoot(cmd, args) {
  if (process.getuid && process.getuid() === 0) run(cmd, args);
  const r = spawnSync("sudo", ["-n", "true"], { stdio: "ignore" });
  if (r.status === 0) run("sudo", [cmd, ...args]);
  run(cmd, args);
}

let pkg = null;

if (platform === "Windows") {
  pkg = newest([
    ["msi", ".msi"],
    ["nsis", ".exe"],
  ]);
  if (!pkg) fail();
  console.log("安装 " + pkg);
  if (pkg.toLowerCase().endsWith(".msi")) run("msiexec", ["/i", pkg, "/qn"]);
  run(pkg, ["/S"]);
} else if (platform === "macOS") {
  pkg = newest([["dmg", ".dmg"]]);
  if (!pkg) fail();
  console.log("打开 " + pkg);
  run("open", [pkg]);
} else {
  let targets = [];
  if (fs.existsSync(confPath)) {
    const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
    const raw = conf.bundle?.targets ?? [];
    targets = (Array.isArray(raw) ? raw : [raw]).map(String).map((s) => s.toLowerCase());
    if (targets.includes("all")) targets = ["rpm", "deb", "appimage"];
  }
  const specs = {
    rpm: ["rpm", ".rpm"],
    deb: ["deb", ".deb"],
    appimage: ["appimage", ".appimage"],
  };
  const wanted = targets.flatMap((t) => (specs[t] ? [specs[t]] : []));
  pkg = newest(wanted);
  if (!pkg) fail();
  console.log("安装 " + pkg);
  if (pkg.toLowerCase().endsWith(".rpm")) {
    if (has("dnf")) asRoot("dnf", ["install", "-y", pkg]);
    else if (has("rpm")) asRoot("rpm", ["-Uvh", "--replacepkgs", pkg]);
    else die("未找到 dnf 或 rpm，无法自动安装 RPM 包");
  } else if (pkg.toLowerCase().endsWith(".deb")) {
    if (has("apt")) asRoot("apt", ["install", "-y", pkg]);
    else if (has("dpkg")) asRoot("dpkg", ["-i", pkg]);
    else die("未找到 apt 或 dpkg，无法自动安装 DEB 包");
  } else {
    die("不支持自动安装的包类型：" + pkg);
  }
}

function has(cmd) {
  return spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
}
function fail() {
  die("未找到可安装的构建产物，请先 make build");
}
function die(msg) {
  console.error(msg);
  process.exit(1);
}
