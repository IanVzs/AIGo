/**
 * Tauri API 封装（设置页面专用）
 *
 * 统一从 window.__TAURI__（或父窗口的）里解析出 invoke / dialog.open，
 * 向外只暴露 SettingsTauri.getApi() 一个入口。
 */
(function (global) {
  'use strict';

  function getApi() {
    var tauri =
      global.__TAURI__ ||
      (global.parent && global.parent !== global ? global.parent.__TAURI__ : undefined);

    if (!tauri) {
      throw new Error('Tauri API is not available in current context');
    }

    var invoke = tauri.core && tauri.core.invoke;
    var dialogOpen =
      (tauri.dialog && tauri.dialog.open) ||
      (tauri.plugin && tauri.plugin.dialog && tauri.plugin.dialog.open);

    if (!invoke) {
      throw new Error('Tauri core.invoke is not available');
    }
    if (!dialogOpen) {
      throw new Error('Tauri dialog.open is not available');
    }

    return { invoke: invoke, dialogOpen: dialogOpen };
  }

  function tryGetInvoke() {
    try {
      return getApi().invoke;
    } catch (_) {
      var tauri =
        global.__TAURI__ ||
        (global.parent && global.parent !== global ? global.parent.__TAURI__ : null);
      if (tauri && tauri.core && typeof tauri.core.invoke === 'function') {
        return tauri.core.invoke;
      }
      return null;
    }
  }

  global.SettingsTauri = {
    getApi: getApi,
    tryGetInvoke: tryGetInvoke
  };
})(window);
