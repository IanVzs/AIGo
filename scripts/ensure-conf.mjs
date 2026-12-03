/** 从模板创建本地 tauri.conf.json（若不存在），然后按平台修正 bundle.targets。 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./cli.mjs";

const args = parseArgs();
const conf = args.conf || "src-tauri/tauri.conf.json";
const template = args.template || "src-tauri/tauri.conf.json.template";

if (!fs.existsSync(conf)) {
  fs.copyFileSync(template, conf);
  console.log(`Created ${conf} from template`);
}

// 版本号以模板为准（模板里是 "../package.json"，由 Tauri 打包时读取）。
// 旧版本曾把 version 写死成具体数字，这里顺手把本地旧配置修正过来，
// 避免 gitignore 的本地 conf 一直停留在某个老版本号上（打包产物版本因此错乱）。
try {
  const templateVersion = JSON.parse(fs.readFileSync(template, "utf8")).version;
  const local = JSON.parse(fs.readFileSync(conf, "utf8"));
  if (local.version !== templateVersion) {
    const from = local.version;
    local.version = templateVersion;
    fs.writeFileSync(conf, JSON.stringify(local, null, 2) + "\n");
    console.log(`[conf] version ${from} -> ${templateVersion}`);
  }
} catch (e) {
  console.error(`[conf] 无法校验 ${conf} 的 version：${e.message}`);
  process.exit(1);
}

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "ensure-targets.mjs");
const r = spawnSync(process.execPath, [script, ...process.argv.slice(2)], { stdio: "inherit" });
if (r.error) {
  console.error(r.error.message);
  process.exit(1);
}
process.exit(r.status === null ? 1 : r.status);
