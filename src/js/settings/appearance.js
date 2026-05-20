/**
 * 外观设置：主题 + 字体（界面字体 / 等宽字体 / 自定义）
 *
 * 暴露给 HTML onclick / onchange 的全局函数：
 *   - toggleTheme()
 *   - changeFontSans(id) / changeFontMono(id)
 *   - applyCustomSans() / applyCustomMono()
 *
 * 初始化入口：SettingsAppearance.init()
 */
(function (global) {
  'use strict';

  function syncThemeToggle(theme) {
    var toggle = document.getElementById('theme-toggle');
    if (toggle) toggle.checked = theme === 'dark';
  }

  function addOptGroup(select, label, items) {
    if (!items.length) return;
    var group = document.createElement('optgroup');
    group.label = label;
    items.forEach(function (item) {
      var opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.label;
      group.appendChild(opt);
    });
    select.appendChild(group);
  }

  function ensureOptionExists(select, id) {
    for (var i = 0; i < select.options.length; i++) {
      if (select.options[i].value === id) return;
    }
    if (id && id.indexOf(ThemeManager.CUSTOM_PREFIX) === 0) {
      var fam = id.slice(ThemeManager.CUSTOM_PREFIX.length);
      var group = select.querySelector('optgroup[label^="自定义"]');
      if (!group) {
        group = document.createElement('optgroup');
        group.label = '自定义';
        select.appendChild(group);
      }
      var opt = document.createElement('option');
      opt.value = id;
      opt.textContent = fam;
      group.appendChild(opt);
    }
  }

  function populateFontSelects() {
    var sansSelect = document.getElementById('font-sans-select');
    var monoSelect = document.getElementById('font-mono-select');

    var detectedSans = ThemeManager.detectFonts(ThemeManager.SANS_CANDIDATES);
    var detectedMono = ThemeManager.detectFonts(ThemeManager.MONO_CANDIDATES);

    addOptGroup(sansSelect, '内置', ThemeManager.SANS_PRESETS);
    if (detectedSans.length) {
      addOptGroup(sansSelect, '系统已安装 (' + detectedSans.length + ')', detectedSans.map(function (f) {
        return { id: ThemeManager.fontIdFor(f), label: f };
      }));
    }

    addOptGroup(monoSelect, '内置', ThemeManager.MONO_PRESETS);
    if (detectedMono.length) {
      addOptGroup(monoSelect, '系统已安装 (' + detectedMono.length + ')', detectedMono.map(function (f) {
        return { id: ThemeManager.fontIdFor(f), label: f };
      }));
    }

    document.getElementById('sans-detect-count').textContent =
      '检测到 ' + detectedSans.length + ' 个系统界面字体';
    document.getElementById('mono-detect-count').textContent =
      '检测到 ' + detectedMono.length + ' 个系统等宽字体';
  }

  function syncFontSelects(fonts) {
    var sansSelect = document.getElementById('font-sans-select');
    var monoSelect = document.getElementById('font-mono-select');
    if (sansSelect) {
      ensureOptionExists(sansSelect, fonts.fontSans);
      sansSelect.value = fonts.fontSans;
    }
    if (monoSelect) {
      ensureOptionExists(monoSelect, fonts.fontMono);
      monoSelect.value = fonts.fontMono;
    }
  }

  function broadcastFont(sansId, monoId) {
    ThemeManager.applyFonts(sansId, monoId);
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'fontChange', fontSans: sansId, fontMono: monoId }, '*');
    } else {
      ThemeManager.persistFonts(sansId, monoId);
    }
  }

  function changeFontSans(id) {
    broadcastFont(id, document.getElementById('font-mono-select').value);
  }
  function changeFontMono(id) {
    broadcastFont(document.getElementById('font-sans-select').value, id);
  }

  function applyCustomSans() {
    var input = document.getElementById('custom-sans-input');
    var family = input.value.trim();
    if (!family) return;
    var id = ThemeManager.fontIdFor(family);
    var select = document.getElementById('font-sans-select');
    ensureOptionExists(select, id);
    select.value = id;
    broadcastFont(id, document.getElementById('font-mono-select').value);
    input.value = '';
  }

  function applyCustomMono() {
    var input = document.getElementById('custom-mono-input');
    var family = input.value.trim();
    if (!family) return;
    var id = ThemeManager.fontIdFor(family);
    var select = document.getElementById('font-mono-select');
    ensureOptionExists(select, id);
    select.value = id;
    broadcastFont(document.getElementById('font-sans-select').value, id);
    input.value = '';
  }

  function toggleTheme() {
    var toggle = document.getElementById('theme-toggle');
    var newTheme = toggle.checked ? 'dark' : 'light';
    ThemeManager.applyTheme(newTheme);
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'themeChange', theme: newTheme }, '*');
    } else {
      ThemeManager.persistTheme(newTheme);
    }
  }

  function bindCustomFontEnter() {
    var sansInput = document.getElementById('custom-sans-input');
    var monoInput = document.getElementById('custom-mono-input');
    if (sansInput) {
      sansInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') applyCustomSans();
      });
    }
    if (monoInput) {
      monoInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') applyCustomMono();
      });
    }
  }

  function init() {
    populateFontSelects();

    ThemeManager.initIframePage({
      onThemeApplied: syncThemeToggle,
      onFontsApplied: syncFontSelects
    });

    bindCustomFontEnter();
  }

  global.toggleTheme = toggleTheme;
  global.changeFontSans = changeFontSans;
  global.changeFontMono = changeFontMono;
  global.applyCustomSans = applyCustomSans;
  global.applyCustomMono = applyCustomMono;

  global.SettingsAppearance = {
    init: init
  };
})(window);
