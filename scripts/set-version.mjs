/**
 * make set-version 的完整实现：校验版本号、写入各文件、git add / commit。
 * 不依赖 sed/perl/bash，cmd.exe / PowerShell / Git Bash 下行为一致。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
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

const files = [
  "package.json",
  "src-tauri/Cargo.toml",
  "src-tauri/tauri.conf.json.template",
  "src/settings.html",
  "src-tauri/Cargo.lock",
];

edit("package.json", semver);
edit("src-tauri/tauri.conf.json", semver); // 本地生成物，不提交
edit("src-tauri/tauri.conf.json.template", semver);
edit("src-tauri/Cargo.toml", (s) =>
  s.replace(/(^version\s*=\s*")[^"]+(")/m, (m, a, b) => a + version + b),
);
edit("src/settings.html", (s) =>
  s.replace(
    /(<span class="setting-value" style="color: var\(--text-tertiary\); font-size: 14px;">)[0-9]+\.[0-9]+\.[0-9]+(<\/span>)/,
    (m, a, b) => a + version + b,
  ),
);
edit("src-tauri/Cargo.lock", (s) =>
  s.replace(/(name = "ai-go"\r?\nversion = ")[^"]+(")/, (m, a, b) => a + version + b),
);

console.log(`已将版本文件更新为 ${version}`);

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
