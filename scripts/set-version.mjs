/**
 * make set-version 的完整实现：校验版本号、写入各文件、git add / commit。
 * 不依赖 sed/perl/bash，cmd.exe / PowerShell / Git Bash 下行为一致。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "./cli.mjs";

const version = (parseArgs().version || process.env.VERSION || "").trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("Usage: node scripts/set-version.mjs --version x.y.z");
  process.exit(1);
}

function edit(file, fn) {
  if (!fs.existsSync(file)) return;
  const before = fs.readFileSync(file, "utf8");
  const after = fn(before);
  if (after !== before) fs.writeFileSync(file, after);
}

const semver = (s) => s.replace(/("version":\s*")[^"]+(")/, (m, a, b) => a + version + b);

// tauri.conf.json(.template) 的 version 指向 "../package.json"，打包时由 Tauri 直接读
// package.json，所以这里不再写死版本号。下面只兜底替换历史上写死的 x.y.z，
// 遇到 "../package.json" 这类路径引用时保持原样。
const semverLiteral = (s) =>
  s.replace(/("version":\s*")(\d+\.\d+\.\d+)(")/, (m, a, v, b) => a + version + b);

const files = [
  "package.json",
  "src-tauri/Cargo.toml",
  "src-tauri/tauri.conf.json.template",
  "src/settings.html",
  "src-tauri/Cargo.lock",
];

edit("package.json", semver);
edit("src-tauri/tauri.conf.json", semverLiteral); // 本地生成物，不提交
edit("src-tauri/tauri.conf.json.template", semverLiteral);
edit("src-tauri/Cargo.toml", (s) =>
  s.replace(/(^version\s*=\s*")[^"]+(")/m, (m, a, b) => a + version + b),
);
edit("src/settings.html", (s) =>
  s.replace(
    /(<span[^>]*\bid="app-version"[^>]*>)[0-9]+\.[0-9]+\.[0-9]+(<\/span>)/,
    (m, a, b) => a + version + b,
  ),
);
edit("src-tauri/Cargo.lock", (s) =>
  s.replace(/(name = "ai-go"\r?\nversion = ")[^"]+(")/, (m, a, b) => a + version + b),
);

console.log(`已将版本文件更新为 ${version}`);

// 一致性自检：打印各处的“实际生效版本”，若有漂移就说清楚
const readVersion = (file, re) => {
  const m = fs.readFileSync(file, "utf8").match(re);
  return m ? m[1] : "?";
};
const pkgVer = readVersion("package.json", /"version":\s*"([^"]+)"/);
const cargoVer = readVersion("src-tauri/Cargo.toml", /^version\s*=\s*"([^"]+)"/m);
const confVer = readVersion("src-tauri/tauri.conf.json.template", /"version":\s*"([^"]+)"/);
const confResolved = confVer.endsWith(".json")
  ? readVersion(path.resolve("src-tauri", confVer), /"version":\s*"([^"]+)"/)
  : confVer;
console.log(
  `[ver] package.json=${pkgVer} Cargo.toml=${cargoVer} tauri.conf.json=${confVer}` +
    (confResolved !== confVer ? ` (-> package.json ${confResolved})` : ""),
);
if (pkgVer !== cargoVer || confResolved !== pkgVer) {
  console.error("[ver] 版本不一致：请检查 tauri.conf.json.template 的 version 是否为 \"../package.json\"");
  process.exit(1);
}
// settings.html 里的版本只是兜底文案（运行时由 getVersion() 覆盖），不同步只提示不阻断
const htmlVer = readVersion("src/settings.html", /id="app-version"[^>]*>([^<]*)</);
if (htmlVer !== version) {
  console.warn(`[ver] settings.html 兜底版本为 ${htmlVer}，与 ${version} 不同（运行时以 getVersion() 为准）`);
}

const add = spawnSync("git", ["add", ...files], { stdio: "inherit" });
if (add.status !== 0) process.exit(add.status || 1);

const staged = spawnSync("git", ["diff", "--cached", "--quiet"], { stdio: "ignore" });
if (staged.status === 0) {
  console.log("No version changes vs HEAD, skip git commit");
  process.exit(0);
}
const commit = spawnSync(
  "git",
  ["commit", "-m", `chore: bump version to ${version}`, "--", ...files],
  { stdio: "inherit" },
);
process.exit(commit.status === null ? 1 : commit.status);
