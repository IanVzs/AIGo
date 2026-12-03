.PHONY: init run build install set-version show-version ensure-conf ensure-targets ensure-icons sign release help

TAURI_CONF := src-tauri/tauri.conf.json
TAURI_TMPL := src-tauri/tauri.conf.json.template

# 平台探测：原生 Windows (OS=Windows_NT) 与 Git Bash / MSYS / Cygwin 下的 Windows 都算 Windows
ifeq ($(OS),Windows_NT)
  PLATFORM := Windows
else
  UNAME_S := $(shell uname -s 2>/dev/null)
  ifneq (,$(filter MINGW% MSYS% CYGWIN%,$(UNAME_S)))
    PLATFORM := Windows
  else ifeq ($(UNAME_S),Darwin)
    PLATFORM := macOS
  else
    PLATFORM := Linux
  endif
endif

# Windows 默认打 NSIS 包；要 MSI 用：make build WIN_BUNDLE_TARGET=msi
WIN_BUNDLE_TARGET ?= nsis

# 签名参数按需拼接，避免向脚本传空参数（cmd.exe 对空参数处理不一致）
SIGN_ARGS := --platform $(PLATFORM)
ifneq ($(strip $(WIN_CERT_FILE)),)
  SIGN_ARGS += --cert "$(WIN_CERT_FILE)"
endif
ifneq ($(strip $(WIN_CERT_PASSWORD)),)
  SIGN_ARGS += --password "$(WIN_CERT_PASSWORD)"
endif
ifneq ($(strip $(WIN_CERT_SUBJECT)),)
  SIGN_ARGS += --subject "$(WIN_CERT_SUBJECT)"
endif
ifneq ($(strip $(SIGNTOOL)),)
  SIGN_ARGS += --signtool "$(SIGNTOOL)"
endif

# 所有 recipe 只用 node / npm / echo / $(MAKE)，不做 bash 风格的环境变量赋值，
# 因此在 PowerShell / cmd.exe / Git Bash 下都能运行。
init:
	@node scripts/init.mjs --bundle-target $(WIN_BUNDLE_TARGET)
	@$(MAKE) --no-print-directory ensure-conf ensure-icons
	@echo init done. Run: make run

ensure-conf:
	@node scripts/ensure-conf.mjs --platform $(PLATFORM) --bundle-target $(WIN_BUNDLE_TARGET) --conf $(TAURI_CONF) --template $(TAURI_TMPL)

ensure-targets:
	@node scripts/ensure-targets.mjs --platform $(PLATFORM) --bundle-target $(WIN_BUNDLE_TARGET) --conf $(TAURI_CONF)

ensure-icons:
	@npm run icons:ensure

run: ensure-conf ensure-icons
	@node scripts/run-npm.mjs run tauri dev

build: ensure-conf ensure-icons
	@node scripts/run-npm.mjs run tauri build

install: build
	@node scripts/install-package.mjs --platform $(PLATFORM) --conf $(TAURI_CONF)

# Windows 签名需 signtool（VS Build Tools 自带）并配置证书：
#   WIN_CERT_FILE / WIN_CERT_PASSWORD（PFX）或 WIN_CERT_SUBJECT（证书存储 subject）
# Linux 签名需 rpm-sign 且 ~/.rpmmacros 配好 %_gpg_name
sign:
	@node scripts/sign-package.mjs $(SIGN_ARGS)

release: build sign
	@echo release done.

# 用法: make set-version VERSION=1.0.2
# 同步写入: package.json, Cargo.toml, Cargo.lock, settings.html（兜底文案）
# tauri.conf.json(.template) 的 version 固定为 "../package.json"，
# 打包版本自动等于 package.json，不需要（也不应该）在这里写死。
set-version:
	@node scripts/set-version.mjs --version $(VERSION)

show-version:
	@node -p "require('./package.json').version"

help:
	@echo "Platform: $(PLATFORM)  |  Windows bundle target: $(WIN_BUNDLE_TARGET)"
	@echo "  make init                           Install toolchain & deps (Node/Rust/Build Tools/NSIS + npm install)"
	@echo "  make run                            Start dev server"
	@echo "  make build                          Build installer"
	@echo "  make build WIN_BUNDLE_TARGET=msi    Build MSI on Windows"
	@echo "  make install                        Build and install locally"
	@echo "  make sign                           Sign newest package (Linux RPM GPG / Windows Authenticode)"
	@echo "  make release                        build + sign"
	@echo "  make set-version VERSION=x.y.z / make show-version"
