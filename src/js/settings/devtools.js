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
    document.addEventListener('aigo-devtoolschange', syncToggle);
  }

  global.toggleDevtoolsShortcuts = toggleDevtoolsShortcuts;
  global.SettingsDevtools = {
    init: init
  };
})(window);
