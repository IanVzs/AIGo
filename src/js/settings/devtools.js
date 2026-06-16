/**
 * 设置页：DevTools 快捷键开关。
 */
(function (global) {
  'use strict';

  function syncToggle() {
    var toggle = document.getElementById('devtools-shortcuts-toggle');
    if (!toggle || !global.ThemeManager) return;
    toggle.checked = global.ThemeManager.isDevtoolsShortcutsEnabled();
  }

  function toggleDevtoolsShortcuts() {
    var toggle = document.getElementById('devtools-shortcuts-toggle');
    if (!toggle || !global.ThemeManager) return;
    global.ThemeManager.setDevtoolsShortcutsEnabled(toggle.checked);
  }

  function init() {
    syncToggle();
    // 把持久化的开关状态同步给顶层窗口：iframe localStorage 互相隔离，
    // 顶层需要据此判定快捷键是否放行（否则重启后要重新拨动开关才生效）。
    if (global.ThemeManager) {
      global.ThemeManager.setDevtoolsShortcutsEnabled(global.ThemeManager.isDevtoolsShortcutsEnabled());
    }
    document.addEventListener('aigo-devtoolschange', syncToggle);
  }

  global.toggleDevtoolsShortcuts = toggleDevtoolsShortcuts;
  global.SettingsDevtools = {
    init: init
  };
})(window);
