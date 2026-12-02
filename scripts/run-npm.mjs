/**
 * 跨平台启动 npm 脚本：临时把 %USERPROFILE%\.cargo\bin 加到 PATH，
 * 解决 Windows 上 rustup 已安装但当前终端 PATH 没刷新的问题。
 * 用法：node scripts/run-npm.mjs run tauri dev
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cargoBin = path.join(os.homedir(), ".cargo", "bin");
if (fs.existsSync(cargoBin)) {
  const parts = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  if (!parts.some((p) => path.resolve(p) === path.resolve(cargoBin))) {
    process.env.PATH = cargoBin + path.delimiter + parts.join(path.delimiter);
  }
}

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

// Windows 上 MSVC 的 lib.exe/link.exe 会在 %TEMP% 里建 lnk{GUID}.tmp，
// 本机系统默认 Temp 目录会导致 LNK1104（无法创建临时文件），
// 因此构建期间把 TEMP/TMP 指向项目内目录，不写系统 Temp。
if (process.platform === "win32") {
  const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  const tmpDir = path.join(projectRoot, ".build-tmp");
  fs.mkdirSync(tmpDir, { recursive: true });
  process.env.TEMP = tmpDir;
  process.env.TMP = tmpDir;
}

const r = spawnSync(npmCmd, process.argv.slice(2), {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (r.error) {
  console.error(r.error.message);
  process.exit(1);
}
process.exit(r.status === null ? 1 : r.status);
