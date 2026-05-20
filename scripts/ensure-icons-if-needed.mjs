/**
 * 在缺少生成物时运行 generate-icons（clone 后首次 dev/build）。
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const stamps = ['src/assets/app-icon.png', 'src-tauri/icons/32x32.png'];

const missing = stamps.filter((rel) => !fs.existsSync(path.join(root, rel)));
if (missing.length > 0) {
  console.log('[icons] 首次生成图标（缺少: %s）…', missing.join(', '));
  execSync('node scripts/generate-icons.mjs', { cwd: root, stdio: 'inherit' });
}
