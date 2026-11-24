/**
 * make sign 的跨平台实现：
 * - Windows: 用 signtool 给最新 MSI/NSIS 安装包做 Authenticode 签名（需配置证书）
 * - Linux:   用 rpmsign 给最新 RPM 加 GPG 签名
 * - macOS:   暂不签名
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs, detectPlatform } from "./cli.mjs";

const args = parseArgs();
const platform = args.platform || process.env.PLATFORM || detectPlatform();
const bundleDir = path.join("src-tauri", "target", "release", "bundle");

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
function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.error) {
    console.log(`未找到 ${cmd}，跳过签名（${r.error.code}）`);
    return 0;
  }
  return r.status === null ? 1 : r.status;
}
function die(msg) {
  console.error(msg);
  process.exit(1);
}

if (platform === "Windows") {
  const cert = args.cert || process.env.WIN_CERT_FILE || "";
  const pass = args.password || process.env.WIN_CERT_PASSWORD || "";
  const subject = args.subject || process.env.WIN_CERT_SUBJECT || "";
  if (!cert && !subject) {
    console.log("未配置 WIN_CERT_FILE / WIN_CERT_SUBJECT，跳过 Authenticode 签名");
    process.exit(0);
  }
  const pkg = newest([
    ["msi", ".msi"],
    ["nsis", ".exe"],
  ]);
  if (!pkg) die("未找到 MSI/NSIS 安装包，请先 make build");
  const signArgs = cert
    ? ["sign", "/fd", "SHA256", "/f", cert, ...(pass ? ["/p", pass] : []), pkg]
    : ["sign", "/fd", "SHA256", "/a", "/n", subject, pkg];
  const status = run(args.signtool || process.env.SIGNTOOL || "signtool", signArgs);
  if (status === 0) console.log("已签名 " + pkg);
  process.exit(status);
} else if (platform === "Linux") {
  if (spawnSync("rpmsign", ["--help"], { stdio: "ignore" }).error) {
    die("rpmsign 未安装。请运行 sudo dnf install rpm-sign");
  }
  const pkg = newest([["rpm", ".rpm"]]);
  if (!pkg) die("未找到 RPM 包，请先 make build");
  console.log("签名 " + pkg);
  const add = run("rpmsign", ["--addsign", pkg]);
  if (add !== 0) process.exit(add);
  const check = run("rpm", ["--checksig", pkg]);
  if (check !== 0) process.exit(check);
  console.log("已签名。公钥见 packaging/RPM-GPG-KEY-aigo-IanVzs.asc，分发对象 sudo rpm --import 即可验证。");
} else {
  console.log("macOS 暂不签名，跳过。");
}
