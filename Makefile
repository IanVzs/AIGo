.PHONY: run build install set-version show-version ensure-conf ensure-icons sign release

TAURI_CONF := src-tauri/tauri.conf.json
TAURI_TMPL := src-tauri/tauri.conf.json.template

ensure-conf:
	@test -f $(TAURI_CONF) || (cp $(TAURI_TMPL) $(TAURI_CONF) && echo '已从模板创建 $(TAURI_CONF)')

ensure-icons:
	@npm run icons:ensure

run: ensure-conf ensure-icons
	npm run tauri dev
build: ensure-conf ensure-icons
	npm run tauri build

install: build
	@pkg=$$(TAURI_CONF='$(TAURI_CONF)' node -e "\
	  const fs = require('fs');\
	  const path = require('path');\
	  const conf = JSON.parse(fs.readFileSync(process.env.TAURI_CONF, 'utf8'));\
	  const raw = conf.bundle && conf.bundle.targets ? conf.bundle.targets : [];\
	  const targets = (Array.isArray(raw) ? raw : [raw]).map(String).map(s => s.toLowerCase());\
	  const allTargets = targets.includes('all') ? ['rpm', 'deb', 'appimage'] : targets;\
	  const specs = {\
	    rpm: { dir: 'rpm', ext: '.rpm' },\
	    deb: { dir: 'deb', ext: '.deb' },\
	    appimage: { dir: 'appimage', ext: '.AppImage' }\
	  };\
	  const files = [];\
	  for (const target of allTargets) {\
	    const spec = specs[target];\
	    if (!spec) continue;\
	    const dir = path.join('src-tauri', 'target', 'release', 'bundle', spec.dir);\
	    if (!fs.existsSync(dir)) continue;\
	    for (const name of fs.readdirSync(dir)) {\
	      if (name.endsWith(spec.ext)) files.push(path.join(dir, name));\
	    }\
	  }\
	  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);\
	  if (files[0]) process.stdout.write(files[0]);\
	"); \
	if [ -z "$$pkg" ]; then \
		echo '未找到 bundle.targets 对应的安装包' >&2; \
		exit 1; \
	fi; \
	echo "安装 $$pkg"; \
	case "$$pkg" in \
		*.rpm) \
			if command -v dnf >/dev/null 2>&1; then sudo dnf install -y "$$pkg"; \
			elif command -v rpm >/dev/null 2>&1; then sudo rpm -Uvh --replacepkgs "$$pkg"; \
			else echo '未找到 dnf 或 rpm，无法自动安装 RPM 包' >&2; exit 1; fi \
			;; \
		*.deb) \
			if command -v apt >/dev/null 2>&1; then sudo apt install -y "$$pkg"; \
			elif command -v dpkg >/dev/null 2>&1; then sudo dpkg -i "$$pkg"; \
			else echo '未找到 apt 或 dpkg，无法自动安装 DEB 包' >&2; exit 1; fi \
			;; \
		*) echo "不支持自动安装的包类型：$$pkg" >&2; exit 1 ;; \
	esac

# 给 build 出来的最新 RPM 加 GPG 签名（仅用于对外发布；本机 make install
# 走的是 dnf @commandline 路径，dnf 默认不校验本地包签名，所以本机用不到）
# 前置：sudo dnf install rpm-sign，且 ~/.rpmmacros 配置好 %_gpg_name
sign:
	@if ! command -v rpmsign >/dev/null 2>&1; then \
		echo '错误：rpmsign 未安装。请运行 sudo dnf install rpm-sign' >&2; \
		exit 1; \
	fi
	@pkg=$$(node -e "\
	  const fs=require('fs'), path=require('path');\
	  const dir=path.join('src-tauri','target','release','bundle','rpm');\
	  if(!fs.existsSync(dir)) process.exit(0);\
	  const files=fs.readdirSync(dir).filter(n=>n.endsWith('.rpm'))\
	    .map(n=>path.join(dir,n))\
	    .sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);\
	  if(files[0]) process.stdout.write(files[0]);\
	"); \
	if [ -z "$$pkg" ]; then \
		echo '错误：未找到 RPM 包，请先 make build' >&2; \
		exit 1; \
	fi; \
	echo "签名 $$pkg"; \
	rpmsign --addsign "$$pkg" && \
	rpm --checksig "$$pkg" && \
	echo "已签名。公钥见 packaging/RPM-GPG-KEY-aigo-IanVzs.asc，分发对象 sudo rpm --import 即可验证。"

# 发布构建：build + sign，产出可供分发的签名 RPM
release: build sign
	@echo "release 完成。"

# 用法: make set-version VERSION=1.0.2
# 同步写入: package.json, Cargo.toml, tauri.conf.json（本地）, tauri.conf.json.template（仓库）, settings.html, Cargo.lock
# git 仅提交被追踪的文件（tauri.conf.json 已 gitignore，不会提交）
VERSION_FILES := package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json.template src/settings.html src-tauri/Cargo.lock
VERSION_SEMVER_RE := ^[0-9]+\.[0-9]+\.[0-9]+$$

set-version:
	@test -n "$(VERSION)" || (echo '用法: make set-version VERSION=x.y.z  （示例: make set-version VERSION=1.0.2）' >&2 && false)
	@echo "$(VERSION)" | grep -qE '$(VERSION_SEMVER_RE)' || (echo 'VERSION 需为语义化版本号 x.y.z（三位数字段）' >&2 && false)
	@VERSION='$(VERSION)' node -e "\
	  const fs = require('fs');\
	  const v = process.env.VERSION;\
	  const p = 'package.json';\
	  const j = JSON.parse(fs.readFileSync(p, 'utf8'));\
	  j.version = v;\
	  fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n');\
	"
	@sed -i 's/^  "version": ".*"/  "version": "$(VERSION)"/' $(TAURI_CONF) 2>/dev/null || true
	@sed -i 's/^  "version": ".*"/  "version": "$(VERSION)"/' $(TAURI_TMPL)
	@sed -i 's/^version = ".*"/version = "$(VERSION)"/' src-tauri/Cargo.toml
	@VERSION='$(VERSION)' perl -i -pe 's/(<span class="setting-value" style="color: var\(--text-tertiary\); font-size: 14px;">)[0-9]+\.[0-9]+\.[0-9]+(<\/span>)/$$1$$ENV{VERSION}$$2/' src/settings.html
	@VERSION='$(VERSION)' perl -i -0777 -pe 's/(name = "ai-go"\nversion = ")[^"]+/$$1$$ENV{VERSION}/' src-tauri/Cargo.lock
	@echo "已统一设置为 $(VERSION)"
	@git add $(VERSION_FILES)
	@if git diff --cached --quiet; then echo '版本文件相对 HEAD 无变化，跳过 git commit'; else git commit -m "chore: bump version to $(VERSION)" -- $(VERSION_FILES); fi

show-version:
	@node -p "require('./package.json').version"
