/**
 * 从唯一入库的源图生成：
 * - src/assets/app-icon.png（UI 标题栏 / favicon，较小体积）
 * - src-tauri/icons/*（Tauri CLI，供打包）
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const src1024 = path.join(root, 'src/assets/app-icon-1024.png');
const appIconOut = path.join(root, 'src/assets/app-icon.png');

if (!fs.existsSync(src1024)) {
  console.error(`[icons] 缺少源图: ${path.relative(root, src1024)}`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(appIconOut), { recursive: true });
fs.mkdirSync(path.join(root, 'src-tauri/icons'), { recursive: true });

await sharp(src1024)
  .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
  .png()
  .toFile(appIconOut);

console.log(`[icons] 已写入 ${path.relative(root, appIconOut)}`);

execSync('npx tauri icon src/assets/app-icon-1024.png -o src-tauri/icons', {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env },
});
