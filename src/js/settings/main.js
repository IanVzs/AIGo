/**
 * 设置页入口：统一初始化各子模块。
 * 注意：需要在其他 settings/*.js 之后加载。
 */
(function () {
  'use strict';

  /**
   * 版本号直接取运行中应用的版本（= 打包时 tauri.conf.json 解析出的 package.json 版本），
   * 页面里写的那串数字只作为极少数情况（无 Tauri API）下的兜底，避免出现「关于页版本 ≠ 安装包版本」。
   */
  function applyAppVersion() {
    var el = document.getElementById('app-version');
    if (!el) return;
    var app = window.__TAURI__ && window.__TAURI__.app;
    if (!app || typeof app.getVersion !== 'function') return;
    app.getVersion().then(function (v) {
      if (v) el.textContent = v;
    }).catch(function () {
      /* 拿不到就保持兜底文案 */
    });
  }

  SettingsAppearance.init();
  applyAppVersion();

  window.addEventListener('load', function () {
    SettingsDataDirectory.init();
    SettingsDevtools.init();
    if (window.SettingsAI) SettingsAI.init();
    if (window.SettingsAgent) SettingsAgent.init();
  });
})();
