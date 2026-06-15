/**
 * 设置页入口：统一初始化各子模块。
 * 注意：需要在其他 settings/*.js 之后加载。
 */
(function () {
  'use strict';

  SettingsAppearance.init();

  window.addEventListener('load', function () {
    SettingsDataDirectory.init();
    SettingsDevtools.init();
    if (window.SettingsAI) SettingsAI.init();
    if (window.SettingsAgent) SettingsAgent.init();
  });
})();
