/**
 * 本地 tauri.conf.json 是 gitignore 的生成物；按当前平台修正 bundle.targets，
 * 避免 Windows 上拿 Linux 模板去打 deb/rpm（macOS 同理）。
 */
import fs from "node:fs";
import { parseArgs, detectPlatform } from "./cli.mjs";

const args = parseArgs();
const confPath = args.conf || process.env.TAURI_CONF || "src-tauri/tauri.conf.json";
const platform = args.platform || process.env.PLATFORM || detectPlatform();
const winTarget = args.bundleTarget || process.env.WIN_BUNDLE_TARGET || "nsis";

if (!fs.existsSync(confPath)) process.exit(0);

const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
conf.bundle = conf.bundle || {};
const current = (Array.isArray(conf.bundle.targets) ? conf.bundle.targets : [conf.bundle.targets])
  .filter(Boolean)
  .map(String);
const foreign = {
  Windows: ["deb", "rpm", "appimage", "dmg", "app"],
  macOS: ["deb", "rpm", "appimage", "msi", "nsis"],
  Linux: ["msi", "nsis", "dmg", "app"],
}[platform] || [];
const defaults = {
  Windows: [winTarget],
  macOS: ["dmg"],
  Linux: ["deb", "rpm"],
}[platform];

if (!defaults) process.exit(0);
const needsDefault =
  current.length === 0 ||
  current.some((t) => foreign.includes(t)) ||
  // Windows 上切换 WIN_BUNDLE_TARGET 时也要生效（例如上次是 nsis，这次要 msi）
  (platform === "Windows" && !current.includes(winTarget));
if (needsDefault) {
  conf.bundle.targets = defaults;
  fs.writeFileSync(confPath, JSON.stringify(conf, null, 2) + "\n");
  console.log(`[conf] ${platform} 平台 bundle.targets -> ${defaults.join(", ")}`);
}
