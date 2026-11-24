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

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "ensure-targets.mjs");
const r = spawnSync(process.execPath, [script, ...process.argv.slice(2)], { stdio: "inherit" });
if (r.error) {
  console.error(r.error.message);
  process.exit(1);
}
process.exit(r.status === null ? 1 : r.status);
