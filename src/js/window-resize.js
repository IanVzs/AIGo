/* ==========================================================================
 *  AI Go · 窗口边缘 resize 热区
 *
 *  用途：decorations: false 时，OS 边缘 resize 命中区没了。这里在前端
 *        铺 8 个透明热区（4 边 + 4 角），mousedown 时调用 Tauri 的
 *        window.startResizeDragging(dir) 交还给窗口管理器处理。
 *
 *  接口：
 *      AigoResizeHandles.mount(target)
 *
 *  约定：
 *      - 只在 decorations: false 的平台注入（目前 Windows / Linux）。
 *        macOS 用原生装饰，mount 前自己判断一下即可（index.html 里控制）。
 *      - 最大化状态下自动隐藏热区。
 * ========================================================================== */

(function (global) {
  'use strict';

  /** Tauri 支持的 resize 方向枚举（字符串形式由 JS 桥接转换） */
  var HTML = [
    '<div class="aigo-rs__t"  data-dir="North"></div>',
    '<div class="aigo-rs__b"  data-dir="South"></div>',
    '<div class="aigo-rs__l"  data-dir="West"></div>',
    '<div class="aigo-rs__r"  data-dir="East"></div>',
    '<div class="aigo-rs__tl" data-dir="NorthWest"></div>',
    '<div class="aigo-rs__tr" data-dir="NorthEast"></div>',
    '<div class="aigo-rs__bl" data-dir="SouthWest"></div>',
    '<div class="aigo-rs__br" data-dir="SouthEast"></div>'
  ].join('');

  /** 兼容 Tauri v2 的 getCurrentWindow / getCurrent */
  function getAppWindow() {
    try {
      var w = global.__TAURI__ && global.__TAURI__.window;
      if (!w) return null;
      if (typeof w.getCurrentWindow === 'function') return w.getCurrentWindow();
      if (typeof w.getCurrent === 'function') return w.getCurrent();
      return null;
    } catch (_) {
      return null;
    }
  }

  /** 同步最大化状态：最大化时隐藏热区 */
  function syncMaximized(root, appWin) {
    if (!appWin || typeof appWin.isMaximized !== 'function') return;
    Promise.resolve(appWin.isMaximized())
      .then(function (max) {
        root.classList.toggle('aigo-rs--disabled', !!max);
      })
      .catch(function () { /* noop */ });
  }

  function bindWindowEvents(root, appWin) {
    if (!appWin) return;
    if (typeof appWin.onResized === 'function') {
      appWin.onResized(function () { syncMaximized(root, appWin); });
    }
  }

  function bindDomEvents(root, appWin) {
    var handles = root.querySelectorAll('[data-dir]');
    for (var i = 0; i < handles.length; i++) {
      (function (node) {
        node.addEventListener('mousedown', function (e) {
          if (e.button !== 0) return;
          if (!appWin || typeof appWin.startResizeDragging !== 'function') return;
          if (root.classList.contains('aigo-rs--disabled')) return;
          e.preventDefault();
          e.stopPropagation();
          try {
            appWin.startResizeDragging(node.getAttribute('data-dir'));
          } catch (_) { /* noop */ }
        });
        /* 禁用热区上的右键菜单，和 titlebar 保持一致 */
        node.addEventListener('contextmenu', function (e) {
          e.preventDefault();
        });
      })(handles[i]);
    }
  }

  function mount(target) {
    var el = typeof target === 'string' ? document.getElementById(target) : target;
    if (!el) return;

    el.classList.add('aigo-rs');
    el.innerHTML = HTML;

    var appWin = getAppWindow();
    bindDomEvents(el, appWin);
    bindWindowEvents(el, appWin);
    syncMaximized(el, appWin);
  }

  global.AigoResizeHandles = { mount: mount };
})(window);
