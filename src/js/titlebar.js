/* ==========================================================================
 *  AI Go · 应用自绘标题栏
 *
 *  思路（参考 VS Code）：
 *    - 底层窗口仍是原生窗口（Tauri 创建）
 *    - 用 HTML/CSS 画一条 24px 的薄标题栏替代被隐藏的原生装饰
 *    - 拖拽 / 最小化 / 最大化 / 关闭 全部调用 Tauri 暴露的原生窗口 API
 *    - 右键仅阻止 webview 默认菜单，不自绘任何山寨菜单
 *
 *  对应到 6 个模块：
 *    1. 窗口壳        → Tauri `decorations: false`
 *    2. 标题栏布局    → renderHtml()
 *    3. 拖拽区域      → data-tauri-drag-region
 *    4. 窗口控制按钮  → doAction()
 *    5. 平台差异适配  → 当前所有桌面平台共用一套（Windows/Linux 右列按钮）
 *    6. 状态同步      → onResized / onFocusChanged 监听，按钮图标和
 *                       `.aigo-tb--inactive` 类名同步真实窗口状态
 * ========================================================================== */
(function () {
  'use strict';

  var CONFIG = {
    iconSrc: 'assets/app-icon.png',
    title: 'AI Go'
  };

  /* ---------- SVG 图形（两套 max 图标：最大化 / 还原） ---------- */

  var SVG = {
    minimize:  '<svg viewBox="0 0 10 10"><line x1="2" y1="5" x2="8" y2="5"/></svg>',
    maximize:  '<svg viewBox="0 0 10 10"><rect x="2" y="2" width="6" height="6"/></svg>',
    // 还原：两个错位的方块
    restore:   '<svg viewBox="0 0 10 10">' +
                 '<rect x="3" y="1.5" width="5.5" height="5.5"/>' +
                 '<rect x="1.5" y="3" width="5.5" height="5.5" fill="var(--bg-secondary)"/>' +
                 '<rect x="1.5" y="3" width="5.5" height="5.5"/>' +
               '</svg>',
    close:     '<svg viewBox="0 0 10 10">' +
                 '<line x1="2" y1="2" x2="8" y2="8"/>' +
                 '<line x1="8" y1="2" x2="2" y2="8"/>' +
               '</svg>'
  };

  /* ---------- 基础工具 ---------- */

  function getAppWindow() {
    if (!window.__TAURI__ || !window.__TAURI__.window) return null;
    var w = window.__TAURI__.window;
    return typeof w.getCurrentWindow === 'function' ? w.getCurrentWindow() : (w.appWindow || null);
  }

  function getInvoke() {
    var tauri = window.__TAURI__;
    if (!tauri) return null;
    if (tauri.core && typeof tauri.core.invoke === 'function') {
      return tauri.core.invoke.bind(tauri.core);
    }
    if (typeof tauri.invoke === 'function') {
      return tauri.invoke.bind(tauri);
    }
    return null;
  }

  /** 识别运行平台：'macos' | 'windows' | 'linux'。用于控制布局适配。 */
  function detectPlatform() {
    var ua = (navigator.userAgent || '').toLowerCase();
    var plat = (navigator.platform || '').toLowerCase();
    if (plat.indexOf('mac') !== -1 || ua.indexOf('mac os') !== -1 || ua.indexOf('macintosh') !== -1) return 'macos';
    if (plat.indexOf('win') !== -1 || ua.indexOf('windows') !== -1) return 'windows';
    return 'linux';
  }

  function escapeAttr(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- 渲染 ---------- */

  function renderHtml(opts) {
    return (
      '<div class="aigo-tb" role="toolbar" aria-label="titlebar" data-platform="' + escapeAttr(opts.platform) + '">' +
        '<div class="aigo-tb__brand">' +
          '<img class="aigo-tb__logo" src="' + escapeAttr(opts.iconSrc) + '" alt="" draggable="false">' +
          '<span class="aigo-tb__title">' + escapeAttr(opts.title) + '</span>' +
        '</div>' +
        '<div class="aigo-tb__drag" data-tauri-drag-region></div>' +
        '<div class="aigo-tb__ctrls">' +
          '<button class="aigo-tb__btn" data-action="minimize" title="最小化" aria-label="最小化">' +
            SVG.minimize +
          '</button>' +
          '<button class="aigo-tb__btn" data-action="toggle-max" title="最大化 / 还原" aria-label="最大化">' +
            SVG.maximize +
          '</button>' +
          '<button class="aigo-tb__btn aigo-tb__btn--close" data-action="close" title="关闭" aria-label="关闭">' +
            SVG.close +
          '</button>' +
        '</div>' +
      '</div>'
    );
  }

  /* ---------- 原生窗口能力桥接 ---------- */

  async function doAction(action, appWin) {
    if (!appWin) return;
    try {
      switch (action) {
        case 'minimize':
          await appWin.minimize();
          return;
        case 'toggle-max':
          if (await appWin.isMaximized()) {
            await appWin.unmaximize();
          } else {
            await appWin.maximize();
          }
          return;
        case 'close':
          await appWin.close();
          return;
      }
    } catch (e) {
      console.error('[titlebar] action failed:', action, e);
    }
  }

  /* ---------- 状态同步（第 6 模块） ---------- */

  function setMaxButtonState(root, isMax) {
    var btn = root.querySelector('[data-action="toggle-max"]');
    if (!btn) return;
    btn.innerHTML = isMax ? SVG.restore : SVG.maximize;
    btn.setAttribute('aria-label', isMax ? '还原' : '最大化');
    btn.setAttribute('title', isMax ? '还原' : '最大化');
  }

  function setActiveState(root, active) {
    root.querySelector('.aigo-tb').classList.toggle('aigo-tb--inactive', !active);
  }

  async function syncInitialState(root, appWin) {
    if (!appWin) return;
    try {
      setMaxButtonState(root, await appWin.isMaximized());
    } catch (_) {}
    try {
      setActiveState(root, await appWin.isFocused());
    } catch (_) {}
  }

  async function bindWindowEvents(root, appWin) {
    if (!appWin) return;

    if (typeof appWin.onResized === 'function') {
      try {
        await appWin.onResized(async function () {
          try { setMaxButtonState(root, await appWin.isMaximized()); } catch (_) {}
        });
      } catch (e) { console.warn('[titlebar] onResized bind failed:', e); }
    }

    if (typeof appWin.onFocusChanged === 'function') {
      try {
        await appWin.onFocusChanged(function (ev) {
          var focused = ev && typeof ev.payload === 'boolean' ? ev.payload : !!ev;
          setActiveState(root, focused);
        });
      } catch (e) { console.warn('[titlebar] onFocusChanged bind failed:', e); }
    }
  }

  /* ---------- DOM 事件 ---------- */

  function bindDomEvents(root, appWin) {
    root.querySelectorAll('[data-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        doAction(btn.getAttribute('data-action'), appWin);
      });
    });

    // 注意：双击拖拽区 → 切换最大化，**不要**在 JS 里再写一遍。
    // 这一行为由窗口管理器（KWin / Mutter ...）在收到 start_move_drag
    // 后原生处理。若再加 JS 的 dblclick 监听，会与 WM 的动作叠加互相抵消。

    root.addEventListener('contextmenu', async function (e) {
      e.preventDefault();
      var invoke = getInvoke();
      if (!invoke) return;
      try {
        await invoke('open_window_operations_menu');
      } catch (err) {
        console.warn('[titlebar] open window operations menu failed:', err);
      }
    });
  }

  /* ---------- 对外 API ---------- */

  /**
   * @param {string|HTMLElement} target
   * @param {{iconSrc?: string, title?: string}} [options]
   */
  function mount(target, options) {
    var el = typeof target === 'string' ? document.getElementById(target) : target;
    if (!el) {
      console.warn('[titlebar] mount target not found:', target);
      return;
    }
    var opts = Object.assign({ platform: detectPlatform() }, CONFIG, options || {});
    el.innerHTML = renderHtml(opts);

    var appWin = getAppWindow();
    bindDomEvents(el, appWin);
    syncInitialState(el, appWin);
    bindWindowEvents(el, appWin);
  }

  window.AigoTitlebar = { mount: mount };
})();
