/**
 * `make init` 的跨平台实现：检测并安装 Tauri 开发 / 打包所需的工具链与依赖。
 * 只安装缺失项，已安装的会跳过。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./cli.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs();
const isWin = process.platform === "win32";
const isMac = process.platform === "darwin";
const platform = isWin ? "Windows" : isMac ? "macOS" : "Linux";
const installed = [];

const log = (msg) => console.log(`\n== ${msg} ==`);
const skip = (msg) => console.log(`[skip] ${msg} 已安装`);
const warn = (msg) => console.warn(`[warn] ${msg}`);
const installedNote = (msg) => installed.push(msg);

function run(cmd, args = [], opts = {}) {
  return spawnSync(cmd, args, { stdio: "inherit", shell: false, ...opts });
}
function ok(cmd, args = []) {
  return run(cmd, args, { stdio: "ignore" }).status === 0;
}
function prependPath(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  const current = process.env.PATH || "";
  if (!current.split(path.delimiter).includes(dir)) {
    process.env.PATH = dir + path.delimiter + current;
  }
}

/* ---------------- Windows: winget / choco ---------------- */

function wingetAvailable() {
  return ok("winget", ["--version"]);
}
function chocoAvailable() {
  return ok("choco", ["--version"]);
}
function wingetHas(id) {
  const r = spawnSync("winget", ["list", "--id", id, "--exact", "--accept-source-agreements"], {
    encoding: "utf8",
  });
  return r.status === 0 && r.stdout.toLowerCase().includes(id.toLowerCase());
}
function tryInstall(label, candidates) {
  if (!candidates.length) {
    warn(`未找到可用的包管理器，无法自动安装 ${label}`);
    return false;
  }
  log(`安装 ${label}`);
  for (const [cmd, args] of candidates) {
    const r = run(cmd, args);
    if (r.status === 0) {
      installedNote(label);
      return true;
    }
    warn(`${cmd} 安装 ${label} 未成功（退出码 ${r.status}），尝试下一个方式`);
  }
  warn(`${label} 未能自动安装，请手动安装后重新运行 make init`);
  return false;
}
/** 安装一个 winget/choco 包；detect 返回 true 则跳过。 */
function ensureWin(label, wingetId, chocoPkg, detect, wingetExtra = []) {
  if (detect()) {
    skip(label);
    return true;
  }
  const candidates = [];
  if (wingetAvailable()) {
    candidates.push([
      "winget",
      [
        "install", "--exact", "--id", wingetId,
        "--accept-package-agreements", "--accept-source-agreements",
        ...wingetExtra,
      ],
    ]);
  }
  if (chocoPkg && chocoAvailable()) {
    candidates.push(["choco", ["install", chocoPkg, "-y", "--no-progress"]]);
  }
  return tryInstall(label, candidates);
}

function nodeMajor() {
  return Number(process.versions.node.split(".")[0]);
}

function ensureNode() {
  if (nodeMajor() >= 18) {
    skip(`Node.js ${process.versions.node}`);
    return;
  }
  if (isWin) {
    ensureWin("Node.js (LTS)", "OpenJS.NodeJS.LTS", "nodejs-lts", () => false);
    prependPath(path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs"));
  } else if (isMac) {
    warn("Node.js 版本过低（需要 18+），请用 nvm / Homebrew 升级后重新运行 make init");
  } else {
    warn("Node.js 版本过低（需要 18+），请安装 Node 18+ 后重新运行 make init");
  }
}

function rustBin() {
  return path.join(os.homedir(), ".cargo", "bin");
}
function ensureRust() {
  if (ok("cargo", ["--version"])) {
    skip("Rust 工具链 (cargo)");
    return;
  }
  if (isWin) {
    ensureWin("Rustup", "Rustlang.Rustup", "rustup", () => false);
    prependPath(rustBin());
    const rustup = path.join(rustBin(), "rustup.exe");
    if (fs.existsSync(rustup)) {
      run(rustup, ["toolchain", "install", "stable"]);
      run(rustup, ["default", "stable"]);
      installedNote("Rust stable 工具链");
    }
    return;
  }
  log("安装 Rust (rustup stable)");
  const r = spawnSync(
    "sh",
    ["-c", "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y"],
    { stdio: "inherit" },
  );
  if (r.status === 0) {
    prependPath(rustBin());
    installedNote("Rust stable 工具链");
  } else {
    warn("Rust 自动安装失败，请手动安装后重新运行 make init");
  }
}

function vsBuildToolsInstalled() {
  const base =
    process.env["ProgramFiles(x86)"] ||
    path.join(process.env.SystemDrive || "C:", "Program Files (x86)");
  const vswhere = path.join(base, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!fs.existsSync(vswhere)) return false;
  const r = spawnSync(
    vswhere,
    ["-products", "*", "-requires", "Microsoft.VisualStudio.Workload.VCTools", "-property", "installationPath"],
    { encoding: "utf8" },
  );
  return r.status === 0 && r.stdout.trim().length > 0;
}
function webview2Installed() {
  const keys = [
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    "HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
  ];
  return keys.some((key) => ok("reg", ["query", key]));
}

/* ---------------- Linux / macOS ---------------- */

function sudoRun(cmd, args) {
  if (process.getuid && process.getuid() === 0) return run(cmd, args);
  if (ok("sudo", ["-n", "true"])) return run("sudo", [cmd, ...args]);
  warn(`需要 sudo 权限，跳过：${cmd} ${args.join(" ")}`);
  return { status: 1 };
}
function linuxDeps() {
  let osId = "";
  try {
    const rel = fs.readFileSync("/etc/os-release", "utf8");
    osId = (/^ID=(.*)$/m.exec(rel)?.[1] || "").replace(/"/g, "").toLowerCase();
  } catch {
    /* ignore */
  }
  let pkgs = [];
  if (/(fedora|rhel|centos)/.test(osId)) {
    pkgs = ["webkit2gtk4.1-devel", "openssl-devel", "gtk3-devel", "libappindicator-gtk3-devel",
      "librsvg2-devel", "gcc", "gcc-c++", "curl", "wget", "file"];
    if (ok("dnf", ["--version"])) return sudoRun("dnf", ["install", "-y", ...pkgs]);
  } else if (/(debian|ubuntu)/.test(osId)) {
    pkgs = ["libwebkit2gtk-4.1-dev", "build-essential", "curl", "wget", "file",
      "libssl-dev", "libgtk-3-dev", "libayatana-appindicator3-dev", "librsvg2-dev"];
    if (ok("apt", ["--version"])) return sudoRun("apt", ["install", "-y", ...pkgs]);
  } else if (/(arch|manjaro)/.test(osId)) {
    pkgs = ["webkit2gtk-4.1", "gtk3", "libappindicator-gtk3", "librsvg", "base-devel",
      "curl", "wget", "file", "openssl"];
    if (ok("pacman", ["--version"])) return sudoRun("pacman", ["-S", "--noconfirm", ...pkgs]);
  }
  warn(`未识别的发行版（${osId || "unknown"}），请按 README 手动安装系统依赖`);
  return { status: 1 };
}

/* ---------------- 主流程 ---------------- */

log(`make init · 当前平台 ${platform}`);

if (isWin) {
  ensureNode();
  ensureRust();
  ensureWin(
    "Microsoft C++ Build Tools (C++ 桌面开发)",
    "Microsoft.VisualStudio.2022.BuildTools",
    "visualstudio2022buildtools",
    vsBuildToolsInstalled,
    ["--override", "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"],
  );
  ensureWin("Microsoft Edge WebView2 Runtime", "Microsoft.EdgeWebView2Runtime", "webview2runtime", webview2Installed);
  ensureWin("NSIS (NSIS 安装包打包需要)", "NSIS.NSIS", "nsis", () => wingetHas("NSIS.NSIS"));
  const target = (args.bundleTarget || process.env.WIN_BUNDLE_TARGET || "nsis").toLowerCase();
  if (target.includes("msi")) {
    ensureWin("WiX Toolset 3 (MSI 打包需要)", "WiXToolset.WiXToolset", "wixtoolset", () =>
      wingetHas("WiXToolset.WiXToolset"));
  }
} else if (isMac) {
  if (!ok("xcode-select", ["-p"])) {
    log("安装 Xcode Command Line Tools（会弹出系统安装窗口，按提示完成）");
    run("xcode-select", ["--install"]);
  } else {
    skip("Xcode Command Line Tools");
  }
  ensureNode();
  ensureRust();
} else {
  linuxDeps();
  ensureNode();
  ensureRust();
}

log("安装前端依赖 npm install");
const npmCmd = isWin ? "npm.cmd" : "npm";
const npmResult = run(npmCmd, ["install"], { cwd: root, shell: isWin });
if (npmResult.status !== 0) {
  warn("npm install 失败，请查看上面的输出后重试");
  process.exitCode = 1;
}

log("init 完成");
if (installed.length) {
  console.log(`本次安装：${installed.join("、")}`);
  console.log("如果新装了 Node / Rust，请重开终端使 PATH 生效，然后再跑一次 make init 确认。");
}
console.log("下一步：make run");
