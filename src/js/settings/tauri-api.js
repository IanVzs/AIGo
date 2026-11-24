/**
 * Tauri API 封装（设置页面专用）
 *
 * 统一从 window.__TAURI__（或父窗口的）里解析出 invoke / dialog.open，
 * 向外只暴露 SettingsTauri.getApi() 一个入口。
 *
 * dialogOpen 会：
 * - 把「取消 / Esc」归一成 null（不抛错、不卡死后续逻辑）
 * - 在原生对话框打开期间及刚关闭后短时间内抑制页面 Esc 关闭弹层，
 *   避免「取消选目录」连带关掉 Skill / MCP 管理窗
 */
(function (global) {
  'use strict';

  var dialogBusy = false;
  var ignoreEscapeUntil = 0;
  var rawDialogOpen = null;

  function markDialogSettled() {
    dialogBusy = false;
    ignoreEscapeUntil = Date.now() + 450;
  }

  function shouldIgnoreEscape() {
    return dialogBusy || Date.now() < ignoreEscapeUntil;
  }

  function isCancelError(err) {
    var msg = String(err && (err.message || err) || '').toLowerCase();
    return (
      msg.indexOf('cancel') !== -1 ||
      msg.indexOf('dismiss') !== -1 ||
      msg.indexOf('abort') !== -1 ||
      msg.indexOf('用户已取消') !== -1
    );
  }

  function normalizePicked(result) {
    if (result == null || result === '') return null;
    if (Array.isArray(result)) return result.length ? result : null;
    return result;
  }

  function wrapDialogOpen(fn) {
    return function dialogOpen(options) {
      dialogBusy = true;
      ignoreEscapeUntil = 0;
      try {
        return Promise.resolve(fn(options)).then(
          function (result) {
            markDialogSettled();
            return normalizePicked(result);
          },
          function (err) {
            markDialogSettled();
            if (isCancelError(err)) return null;
            throw err;
          }
        );
      } catch (err) {
        markDialogSettled();
        if (isCancelError(err)) return Promise.resolve(null);
        return Promise.reject(err);
      }
    };
  }

  function resolveTauri() {
    return (
      global.__TAURI__ ||
      (global.parent && global.parent !== global ? global.parent.__TAURI__ : undefined)
    );
  }

  function getApi() {
    var tauri = resolveTauri();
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

    if (rawDialogOpen !== dialogOpen) {
      rawDialogOpen = dialogOpen;
    }

    return {
      invoke: invoke,
      dialogOpen: wrapDialogOpen(dialogOpen),
      shouldIgnoreEscape: shouldIgnoreEscape
    };
  }

  function tryGetInvoke() {
    try {
      return getApi().invoke;
    } catch (_) {
      var tauri = resolveTauri();
      if (tauri && tauri.core && typeof tauri.core.invoke === 'function') {
        return tauri.core.invoke;
      }
      return null;
    }
  }

  global.SettingsTauri = {
    getApi: getApi,
    tryGetInvoke: tryGetInvoke,
    shouldIgnoreEscape: shouldIgnoreEscape
  };
})(window);
