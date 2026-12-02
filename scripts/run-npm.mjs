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

  // 本机 WebView2 运行时（158.0.4370.45）从项目目录启动 dev 版 exe 时，
  // 用默认数据目录（%LOCALAPPDATA%\com.ian.ai-go\EBWebView）会在
  // msedge.dll 里 0x80000003 崩溃，窗口纯白无报错；安装版不受影响。
  // 给 dev 进程指定独立数据目录即可恢复（实测无需禁用 GPU）。
  if (process.argv.slice(2).includes("dev")) {
    process.env.WEBVIEW2_USER_DATA_FOLDER = path.join(tmpDir, "webview2-profile");
  }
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
