/**
 * AI Go 全局主题 + 字体管理
 *
 * 主题   键名 theme (light | dark)
 * 字体   键名 fontSans / fontMono
 *        值 = 预置 id 或 "custom:FontFamily Name"
 *
 * iframe: themeRequest / themeChange / fontChange
 * CustomEvent: aigo-themechange / aigo-fontchange
 */
(function (global) {

  function installBrowserContextMenuGuard() {
    if (!global.document || global.__AIGO_CONTEXT_MENU_GUARD__) return;
    global.__AIGO_CONTEXT_MENU_GUARD__ = true;
    global.document.addEventListener('contextmenu', function (event) {
      event.preventDefault();
    }, true);
  }

  var DEVTOOLS_SHORTCUTS_KEY = 'devtoolsShortcutsEnabled';
  var DEVTOOLS_TOGGLE_MSG = 'aigo-devtools-toggle';
  var DEVTOOLS_SET_MSG = 'aigo-devtools-set';

  function topWindow() {
    try { return global.top || global; } catch (e) { return global; }
  }
  function isTopWindow() {
    try { return global.top === global; } catch (e) { return true; }
  }

  function isDevtoolsShortcutsEnabled() {
    try { return localStorage.getItem(DEVTOOLS_SHORTCUTS_KEY) === 'true'; }
    catch (e) { return false; }
  }

  function persistDevtoolsLocal(enabled) {
    try { localStorage.setItem(DEVTOOLS_SHORTCUTS_KEY, enabled ? 'true' : 'false'); } catch (e) {}
    try {
      document.dispatchEvent(new CustomEvent('aigo-devtoolschange', { detail: { enabled: !!enabled } }));
    } catch (e) {}
  }

  // iframe 的 localStorage 在本 WebView 里互相隔离：开关在「设置」iframe 里写，但快捷键会在
  // 任意获得焦点的 iframe / 顶层触发——各自读隔离的 localStorage 永远是 false，于是开关“失效”。
  // 解法：把权威状态与真正的 toggle 都集中到顶层窗口，子页通过 postMessage 汇聚（postMessage
  // 是跨 frame 可靠通道，与主题 / 字体同步用的是同一套机制）。
  function setDevtoolsShortcutsEnabled(enabled) {
    persistDevtoolsLocal(enabled);
    try {
      var top = topWindow();
      if (top && top !== global && typeof top.postMessage === 'function') {
        top.postMessage({ type: DEVTOOLS_SET_MSG, enabled: !!enabled }, '*');
      }
    } catch (e) {}
  }

  function toggleDevtoolsViaTauri() {
    var internals = global.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== 'function') return;
    internals.invoke('plugin:webview|internal_toggle_devtools').catch(function (err) {
      console.warn('[devtools] toggle failed:', err);
    });
  }

  function installDevtoolsShortcuts() {
    if (!global.document || global.__AIGO_DEVTOOLS_SHORTCUTS__) return;
    global.__AIGO_DEVTOOLS_SHORTCUTS__ = true;

    // 仅顶层窗口持有权威开关状态并执行真正的 toggle；子页的快捷键 / 设置变更都 postMessage 汇聚到这里。
    global.addEventListener('message', function (event) {
      var data = event.data;
      if (!data || !isTopWindow()) return;
      if (data.type === DEVTOOLS_SET_MSG) {
        persistDevtoolsLocal(!!data.enabled);
      } else if (data.type === DEVTOOLS_TOGGLE_MSG) {
        if (isDevtoolsShortcutsEnabled()) toggleDevtoolsViaTauri();
      }
    });

    global.document.addEventListener('keydown', function (event) {
      var isF12 = event.key === 'F12' || event.code === 'F12';
      var isInspectShortcut = event.ctrlKey && event.shiftKey && event.code === 'KeyI';
      if (!isF12 && !isInspectShortcut) return;

      event.preventDefault();
      event.stopImmediatePropagation();

      // 统一交给顶层判定与执行（自己就是顶层时，postMessage 给自己同样成立）。
      try { topWindow().postMessage({ type: DEVTOOLS_TOGGLE_MSG }, '*'); } catch (e) {}
    }, true);
  }

  installBrowserContextMenuGuard();
  installDevtoolsShortcuts();

  /* ========== 主题 ========== */

  var THEME_KEY = 'theme';
  var VALID_THEMES = { light: true, dark: true };

  function normalizeTheme(t) { return VALID_THEMES[t] ? t : 'light'; }

  function getStoredTheme() {
    try { return normalizeTheme(localStorage.getItem(THEME_KEY)); }
    catch (e) { return 'light'; }
  }
  function persistTheme(t) {
    try { localStorage.setItem(THEME_KEY, normalizeTheme(t)); } catch (e) {}
  }
  function applyTheme(theme) {
    var t = normalizeTheme(theme);
    if (document.body) document.body.setAttribute('data-theme', t);
    try { document.dispatchEvent(new CustomEvent('aigo-themechange', { detail: { theme: t } })); } catch (e) {}
    return t;
  }
  function getCurrentTheme() {
    var raw = document.body && document.body.getAttribute('data-theme');
    return normalizeTheme(raw || getStoredTheme());
  }

  /* ========== 字体检测 (canvas 测宽) ========== */

  var _detectCache = {};

  function isFontAvailable(family) {
    if (_detectCache[family] !== undefined) return _detectCache[family];
    try {
      var canvas = document.createElement('canvas');
      var ctx = canvas.getContext('2d');
      var testStr = 'abcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()';
      var size = '72px';
      var baselines = ['monospace', 'sans-serif', 'serif'];
      for (var i = 0; i < baselines.length; i++) {
        ctx.font = size + ' ' + baselines[i];
        var baseW = ctx.measureText(testStr).width;
        ctx.font = size + " '" + family + "', " + baselines[i];
        if (ctx.measureText(testStr).width !== baseW) {
          _detectCache[family] = true;
          return true;
        }
      }
    } catch (e) {}
    _detectCache[family] = false;
    return false;
  }

  /* ========== 字体预置 + 候选检测列表 ========== */

  var FONT_SANS_KEY = 'fontSans';
  var FONT_MONO_KEY = 'fontMono';
  var CUSTOM_PREFIX = 'custom:';

  var SANS_PRESETS = [
    { id: 'inter',  label: 'Inter (内置)', css: "'Inter', system-ui, -apple-system, 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif", builtin: true },
    { id: 'system', label: '系统默认',     css: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans', 'Helvetica Neue', Arial, 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif", builtin: true },
  ];

  var MONO_PRESETS = [
    { id: 'jetbrains',   label: 'JetBrains Mono (内置)', css: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', ui-monospace, monospace", builtin: true },
    { id: 'system-mono', label: '系统等宽',               css: "ui-monospace, 'Courier New', monospace", builtin: true },
  ];

  var SANS_CANDIDATES = [
    'SF Pro Display', 'SF Pro Text', 'Helvetica Neue', 'Avenir Next', 'Avenir',
    'Segoe UI', 'Segoe UI Variable', 'Calibri', 'Tahoma', 'Verdana', 'Trebuchet MS',
    'Noto Sans', 'Noto Sans CJK SC', 'Ubuntu', 'Cantarell', 'DejaVu Sans',
    'Liberation Sans', 'Droid Sans', 'WenQuanYi Micro Hei',
    'Roboto', 'Open Sans', 'Lato', 'Poppins', 'Montserrat', 'Raleway',
    'Source Sans 3', 'Source Sans Pro', 'IBM Plex Sans', 'Nunito', 'Mukta',
    'PT Sans', 'Fira Sans', 'Work Sans', 'DM Sans', 'Manrope', 'Plus Jakarta Sans',
    'Arial', 'Helvetica',
  ];

  var MONO_CANDIDATES = [
    'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Cascadia Mono',
    'Source Code Pro', 'SF Mono', 'Menlo', 'Monaco',
    'Consolas', 'Lucida Console',
    'DejaVu Sans Mono', 'Liberation Mono', 'Noto Sans Mono',
    'Ubuntu Mono', 'Hack', 'Inconsolata', 'Iosevka', 'Victor Mono',
    'IBM Plex Mono', 'Anonymous Pro', 'Droid Sans Mono',
    'Courier New', 'Courier',
  ];

  function detectFonts(candidates) {
    var result = [];
    for (var i = 0; i < candidates.length; i++) {
      if (isFontAvailable(candidates[i])) result.push(candidates[i]);
    }
    return result;
  }

  function fontIdFor(family) { return CUSTOM_PREFIX + family; }

  function cssFallback(family, type) {
    var fallback = type === 'mono'
      ? ", ui-monospace, monospace"
      : ", system-ui, sans-serif";
    return "'" + family + "'" + fallback;
  }

  /* ========== 字体解析 / 持久化 ========== */

  function resolveFont(stored, presets, type) {
    if (!stored) return presets[0];
    if (stored.indexOf(CUSTOM_PREFIX) === 0) {
      var fam = stored.slice(CUSTOM_PREFIX.length);
      return { id: stored, label: fam, css: cssFallback(fam, type) };
    }
    for (var i = 0; i < presets.length; i++) {
      if (presets[i].id === stored) return presets[i];
    }
    return presets[0];
  }

  function getStoredFonts() {
    var sans, mono;
    try { sans = localStorage.getItem(FONT_SANS_KEY); } catch (e) {}
    try { mono = localStorage.getItem(FONT_MONO_KEY); } catch (e) {}
    return {
      fontSans: resolveFont(sans, SANS_PRESETS, 'sans').id,
      fontMono: resolveFont(mono, MONO_PRESETS, 'mono').id
    };
  }

  function persistFonts(sansId, monoId) {
    try {
      localStorage.setItem(FONT_SANS_KEY, sansId);
      localStorage.setItem(FONT_MONO_KEY, monoId);
    } catch (e) {}
  }

  function applyFonts(sansId, monoId) {
    var sans = resolveFont(sansId, SANS_PRESETS, 'sans');
    var mono = resolveFont(monoId, MONO_PRESETS, 'mono');
    var root = document.documentElement;
    if (root) {
      root.style.setProperty('--font-sans', sans.css);
      root.style.setProperty('--font-mono', mono.css);
    }
    try {
      document.dispatchEvent(new CustomEvent('aigo-fontchange', {
        detail: { fontSans: sans.id, fontMono: mono.id }
      }));
    } catch (e) {}
    return { fontSans: sans.id, fontMono: mono.id };
  }

  function getCurrentFonts() { return getStoredFonts(); }

  /* ========== iframe 桥接 ========== */

  function initIframePage(options) {
    options = options || {};

    window.addEventListener('message', function (event) {
      if (!event.data) return;
      if (event.data.type === 'themeChange') {
        var t = applyTheme(event.data.theme);
        if (typeof options.onThemeApplied === 'function') options.onThemeApplied(t);
      }
      if (event.data.type === 'fontChange') {
        var f = applyFonts(event.data.fontSans, event.data.fontMono);
        if (typeof options.onFontsApplied === 'function') options.onFontsApplied(f);
      }
    });

    window.addEventListener('load', function () {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'themeRequest', iframeId: window.name }, '*');
      } else {
        var t = applyTheme(getStoredTheme());
        if (typeof options.onThemeApplied === 'function') options.onThemeApplied(t);
        var f = getStoredFonts();
        applyFonts(f.fontSans, f.fontMono);
        if (typeof options.onFontsApplied === 'function') options.onFontsApplied(f);
      }
    });
  }

  /* ========== 导出 ========== */

  global.ThemeManager = {
    STORAGE_KEY: THEME_KEY,
    DEVTOOLS_SHORTCUTS_KEY: DEVTOOLS_SHORTCUTS_KEY,
    normalize: normalizeTheme,
    getStoredTheme: getStoredTheme,
    persistTheme: persistTheme,
    applyTheme: applyTheme,
    getCurrentTheme: getCurrentTheme,

    SANS_PRESETS: SANS_PRESETS,
    MONO_PRESETS: MONO_PRESETS,
    SANS_CANDIDATES: SANS_CANDIDATES,
    MONO_CANDIDATES: MONO_CANDIDATES,
    CUSTOM_PREFIX: CUSTOM_PREFIX,
    isFontAvailable: isFontAvailable,
    detectFonts: detectFonts,
    fontIdFor: fontIdFor,
    resolveFont: resolveFont,

    getStoredFonts: getStoredFonts,
    persistFonts: persistFonts,
    applyFonts: applyFonts,
    getCurrentFonts: getCurrentFonts,

    isDevtoolsShortcutsEnabled: isDevtoolsShortcutsEnabled,
    setDevtoolsShortcutsEnabled: setDevtoolsShortcutsEnabled,

    initIframePage: initIframePage
  };
})(typeof window !== 'undefined' ? window : this);
