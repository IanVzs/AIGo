/**
 * 本地搜索页（src/search.html）
 * 后端命令见 src-tauri/src/commands/local_search.rs
 */
(function () {
  'use strict';

  function getInvoke() {
    var t = window.__TAURI__ ||
      (window.parent && window.parent !== window ? window.parent.__TAURI__ : null);
    if (!t) return null;
    if (t.core && typeof t.core.invoke === 'function') return t.core.invoke.bind(t.core);
    if (typeof t.invoke === 'function') return t.invoke.bind(t);
    return null;
  }

  var invoke = getInvoke();
  var S = {
    roots: [],
    indexed_files: 0,
    indexed_content: 0,
    index_bytes: 0,
    last_scan_ms: 0,
    scanning: false,
    scan_seen: 0,
    scan_indexed: 0
  };
  var results = [];
  var total = 0;
  var limit = 50;
  var query = '';
  var mode = 'all';
  var selected = -1;
  var loading = false;
  var searchTimer = null;
  var pollTimer = null;
  var toastTimer = null;
  var els = {};

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function highlight(text, q) {
    var raw = String(text == null ? '' : text);
    if (!q) return esc(raw);
    var lowerRaw = raw.toLowerCase();
    var lowerQ = q.toLowerCase();
    if (!lowerQ) return esc(raw);
    var out = '';
    var pos = 0;
    var idx;
    while ((idx = lowerRaw.indexOf(lowerQ, pos)) !== -1) {
      out += esc(raw.slice(pos, idx));
      out += '<mark class="ls-hl">' + esc(raw.slice(idx, idx + lowerQ.length)) + '</mark>';
      pos = idx + lowerQ.length;
    }
    out += esc(raw.slice(pos));
    return out;
  }

  function formatSize(bytes) {
    var n = Number(bytes);
    if (!isFinite(n) || n < 0) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function pad(x) { return x < 10 ? '0' + x : String(x); }

  function formatTime(ms) {
    if (!ms) return '—';
    var d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function formatTimeFull(ms) {
    if (!ms) return '';
    var d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function baseName(p) {
    var parts = String(p || '').split(/[\\/]/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(p || '');
  }

  function fileTile(ext, name) {
    var e = String(ext || '').trim();
    if (!e) {
      var lower = String(name || '').toLowerCase();
      if (lower === 'makefile') e = 'mk';
      else if (lower === 'dockerfile') e = 'docker';
    }
    e = e.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();
    return e || 'FILE';
  }

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('show'); }, 2800);
  }

  /* ========== 状态 / 目录 ========== */

  async function refreshState() {
    try {
      var s = await invoke('local_search_state');
      applyState(s);
      if (s.scanning) startPolling();
    } catch (err) {
      toast('读取索引状态失败：' + (err && err.message ? err.message : err));
    }
  }

  function applyState(s) {
    S = s || S;
    renderStats();
    renderRoots();
    if (!query) renderResults(null);
  }

  function startPolling() {
    if (pollTimer) return;
    var tick = async function () {
      if (!S.scanning) { pollTimer = null; return; }
      try {
        var s = await invoke('local_search_state');
        S = s;
        renderStats();
        if (!s.scanning) {
          pollTimer = null;
          renderRoots();
          runSearch(true);
          return;
        }
      } catch (err) { /* 轮询失败忽略，下一轮继续 */ }
      pollTimer = setTimeout(tick, 400);
    };
    // 用 setTimeout 链串行轮询：上一次返回后才发下一次，避免请求堆积
    pollTimer = setTimeout(tick, 400);
  }

  function stopPolling() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }

  function renderStats() {
    els.statFiles.textContent = Number(S.indexed_files || 0).toLocaleString();
    els.statContent.textContent = Number(S.indexed_content || 0).toLocaleString();
    els.statBytes.textContent = S.index_bytes ? formatSize(S.index_bytes) : '—';
    els.statScan.textContent = formatTime(S.last_scan_ms);
    els.statScan.title = formatTimeFull(S.last_scan_ms);
    els.btnScan.disabled = !!S.scanning;
    els.btnScan.textContent = S.scanning ? '扫描中…' : (S.last_scan_ms ? '重新扫描' : '扫描索引');
    if (els.btnCancelScan) {
      els.btnCancelScan.style.display = S.scanning ? '' : 'none';
      if (!S.scanning) {
        els.btnCancelScan.disabled = false;
        els.btnCancelScan.textContent = '取消扫描';
      }
    }
    els.scanProgress.classList.toggle('active', !!S.scanning);
    if (S.scanning) {
      els.scanProgressText.textContent = '正在扫描… 已发现 ' +
        Number(S.scan_seen || 0).toLocaleString() + ' 个文件，已更新 ' +
        Number(S.scan_indexed || 0).toLocaleString() + ' 个';
    }
  }

  function renderRoots() {
    var roots = S.roots || [];
    if (!roots.length) {
      els.rootsList.innerHTML = '<div class="roots-empty">还没有搜索目录<br />添加一个文件夹，建立只读的本地索引</div>';
      return;
    }
    els.rootsList.innerHTML = roots.map(function (r, i) {
      return '<div class="root-card' + (r.exists ? '' : ' missing') + '" title="' + esc(r.path) + '">' +
        '<span class="root-icon">' + (r.exists ? '📁' : '⚠️') + '</span>' +
        '<div class="root-info">' +
          '<div class="root-name">' + esc(baseName(r.path)) + '</div>' +
          '<div class="root-path">' + esc(r.exists ? r.path : '目录不存在：' + r.path) + '</div>' +
        '</div>' +
        '<span class="root-count" title="已索引文件数">' + Number(r.files || 0).toLocaleString() + '</span>' +
        '<button type="button" class="icon-btn" title="移除目录（不删除原文件）" data-remove="' + i + '">×</button>' +
      '</div>';
    }).join('');
  }

  async function addRoot() {
    try {
      var picked = await invoke('local_search_pick_root');
      if (!picked) return;
      var s = await invoke('local_search_add_root', { path: picked });
      applyState(s);
      runScan();
    } catch (err) {
      toast('添加目录失败：' + (err && err.message ? err.message : err));
    }
  }

  async function removeRoot(idx) {
    var r = S.roots && S.roots[idx];
    if (!r) return;
    try {
      var s = await invoke('local_search_remove_root', { path: r.path });
      applyState(s);
      runSearch(true);
    } catch (err) {
      toast('移除目录失败：' + (err && err.message ? err.message : err));
    }
  }

  async function cancelScan() {
    if (!S.scanning) return;
    if (els.btnCancelScan) {
      els.btnCancelScan.disabled = true;
      els.btnCancelScan.textContent = '正在取消…';
    }
    try {
      await invoke('local_search_cancel_scan');
    } catch (err) {
      toast('取消扫描失败：' + (err && err.message ? err.message : err));
    }
  }

  async function runScan() {
    if (S.scanning) return;
    S.scanning = true;
    S.scan_seen = 0;
    S.scan_indexed = 0;
    renderStats();
    startPolling();
    try {
      var s = await invoke('local_search_scan');
      stopPolling();
      applyState(s);
      runSearch(true);
    } catch (err) {
      stopPolling();
      toast('扫描失败：' + (err && err.message ? err.message : err));
      refreshState();
    }
  }

  /* ========== 搜索 ========== */

  async function runSearch(reset) {
    if (reset) {
      selected = -1;
      if (results.length) results = [];
    }
    var offset = reset ? 0 : results.length;
    loading = true;
    try {
      var page = await invoke('local_search_query', {
        query: query,
        mode: mode,
        limit: limit,
        offset: offset
      });
      if (reset) results = page.items;
      else results = results.concat(page.items);
      total = page.total;
      loading = false;
      renderResults(reset ? page.took_ms : null);
      if (reset) els.results.scrollTop = 0;
    } catch (err) {
      loading = false;
      els.results.innerHTML = '<div class="hero-empty"><div class="hero-icon">⚠️</div>' +
        '<h2>搜索失败</h2><p>' + esc(err && err.message ? err.message : err) + '</p></div>';
    }
  }

  function loadMore() {
    if (loading || results.length >= total) return;
    runSearch(false);
  }

  function heroHtml(icon, title, desc, ctaAction, ctaText) {
    return '<div class="hero-empty">' +
      '<div class="hero-icon">' + icon + '</div>' +
      '<h2>' + title + '</h2>' +
      '<p>' + desc + '</p>' +
      (ctaAction ? '<button type="button" class="btn primary" data-hero-action="' + ctaAction + '">' + ctaText + '</button>' : '') +
      '</div>';
  }

  function renderResults(tookMs) {
    var hasRoots = !!(S.roots && S.roots.length);
    if (!results.length) {
      els.results.innerHTML = heroHtml('🔎', '输入关键词开始搜索',
        '按文件名或文件内容搜索已索引的目录。<br />支持 ↑ ↓ 选择、Enter 打开。');
      els.resultMeta.textContent = '';
      els.btnMore.style.display = 'none';
      if (query) {
        els.results.innerHTML = heroHtml('∅', '没有找到匹配「' + esc(query) + '」的文件',
          '换一个更短的关键词，或切换上方搜索范围（全部 / 文件名 / 内容）。');
      } else if (!hasRoots) {
        els.results.innerHTML = heroHtml('📁', '先添加一个搜索目录',
          '选择本机的文件夹，aigo 会只在本地建立只读索引，<br />用于按文件名和正文内容快速检索。', 'add-root', '＋ 添加搜索目录');
      } else if (!S.indexed_files) {
        els.results.innerHTML = heroHtml('🧭', '还没有建立索引',
          '点击左侧「扫描索引」为已添加的目录建立索引，之后就能秒搜文件名和正文。', 'scan', '扫描索引');
      }
      return;
    }

    var q = query;
    els.results.innerHTML = results.map(function (item, i) {
      var snippet = item.snippet
        ? '<div class="result-snippet" title="' + esc(item.snippet) + '">' + highlight(item.snippet, q) + '</div>'
        : '';
      return '<div class="result-card' + (i === selected ? ' selected' : '') + '" data-idx="' + i + '">' +
        '<div class="file-tile">' + esc(fileTile(item.ext, item.name)) + '</div>' +
        '<div class="result-body">' +
          '<div class="result-name" title="' + esc(item.name) + '">' + highlight(item.name, q) + '</div>' +
          '<div class="result-dir" title="' + esc(item.dir) + '">' + esc(item.dir) + '</div>' +
          snippet +
        '</div>' +
        '<div class="result-side">' +
          '<div class="result-meta-line">' + formatSize(item.size) + '</div>' +
          '<div class="result-meta-line" title="' + esc(formatTimeFull(item.mtime)) + '">' + formatTime(item.mtime) + '</div>' +
          '<div class="result-actions">' +
            '<button type="button" class="mini-btn" data-action="open" data-idx="' + i + '">打开</button>' +
            '<button type="button" class="mini-btn" data-action="reveal" data-idx="' + i + '">定位</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    if (q) {
      els.resultMeta.textContent = '共 ' + Number(total).toLocaleString() + ' 条' +
        (tookMs != null ? ' · ' + tookMs + ' ms' : '') + ' · 已显示 ' + results.length;
    } else {
      els.resultMeta.textContent = '最近修改 · 共 ' + Number(total).toLocaleString() + ' 个文件' +
        ' · 已显示 ' + results.length;
    }
    els.btnMore.style.display = results.length < total ? '' : 'none';
  }

  function select(idx) {
    selected = idx;
    var cards = els.results.querySelectorAll('.result-card');
    Array.prototype.forEach.call(cards, function (c, i) {
      c.classList.toggle('selected', i === idx);
    });
  }

  function moveSelection(delta) {
    if (!results.length) return;
    var next = selected + delta;
    if (selected < 0) next = delta > 0 ? 0 : results.length - 1;
    if (next < 0) next = 0;
    if (next >= results.length) next = results.length - 1;
    select(next);
    var card = els.results.querySelector('.result-card[data-idx="' + next + '"]');
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
  }

  async function activate(action, idx) {
    var item = results[idx];
    if (!item) return;
    var cmd = action === 'reveal' ? 'local_search_reveal' : 'local_search_open';
    try {
      await invoke(cmd, { path: item.path });
    } catch (err) {
      toast((action === 'reveal' ? '定位失败：' : '打开失败：') + (err && err.message ? err.message : err));
    }
  }

  /* ========== 事件绑定 ========== */

  function bindEvents() {
    els.searchInput.addEventListener('input', function () {
      query = els.searchInput.value.trim();
      els.btnClear.classList.toggle('show', !!els.searchInput.value);
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { runSearch(true); }, 180);
    });

    els.btnClear.addEventListener('click', function () {
      clearSearch();
      els.searchInput.focus();
    });

    els.modeTabs.addEventListener('click', function (e) {
      var btn = e.target.closest('.mode-btn');
      if (!btn) return;
      mode = btn.getAttribute('data-mode') || 'all';
      Array.prototype.forEach.call(els.modeTabs.querySelectorAll('.mode-btn'), function (b) {
        b.classList.toggle('active', b === btn);
      });
      runSearch(true);
    });

    els.btnAddRoot.addEventListener('click', addRoot);
    els.btnScan.addEventListener('click', runScan);
    if (els.btnCancelScan) els.btnCancelScan.addEventListener('click', cancelScan);
    els.btnMore.addEventListener('click', loadMore);

    els.rootsList.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-remove]');
      if (!btn) return;
      removeRoot(Number(btn.getAttribute('data-remove')));
    });

    els.results.addEventListener('click', function (e) {
      var heroBtn = e.target.closest('[data-hero-action]');
      if (heroBtn) {
        var act = heroBtn.getAttribute('data-hero-action');
        if (act === 'add-root') addRoot();
        else if (act === 'scan') runScan();
        return;
      }
      var actionBtn = e.target.closest('[data-action]');
      if (actionBtn) {
        e.stopPropagation();
        activate(actionBtn.getAttribute('data-action'), Number(actionBtn.getAttribute('data-idx')));
        return;
      }
      var card = e.target.closest('.result-card');
      if (card) select(Number(card.getAttribute('data-idx')));
    });

    els.results.addEventListener('dblclick', function (e) {
      var card = e.target.closest('.result-card');
      if (card) activate('open', Number(card.getAttribute('data-idx')));
    });

    document.addEventListener('keydown', function (e) {
      var inInput = document.activeElement === els.searchInput;
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        els.searchInput.focus();
        els.searchInput.select();
        return;
      }
      if (e.key === 'Escape') {
        if (inInput && (els.searchInput.value || query)) {
          e.preventDefault();
          clearSearch();
        }
        return;
      }
      if (e.key === 'ArrowDown') {
        if (!results.length) return;
        e.preventDefault();
        moveSelection(1);
        return;
      }
      if (e.key === 'ArrowUp') {
        if (!results.length) return;
        e.preventDefault();
        moveSelection(-1);
        return;
      }
      if (e.key === 'Enter') {
        if (inInput) {
          e.preventDefault();
          if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
          query = els.searchInput.value.trim();
          runSearch(true);
        } else if (selected >= 0) {
          e.preventDefault();
          activate(e.ctrlKey || e.metaKey ? 'reveal' : 'open', selected);
        }
      }
    });
  }

  function clearSearch() {
    if (!els.searchInput) return;
    els.searchInput.value = '';
    query = '';
    els.btnClear.classList.remove('show');
    if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
    runSearch(true);
  }

  function init() {
    els = {
      rootsList: $('rootsList'),
      btnAddRoot: $('btnAddRoot'),
      statFiles: $('statFiles'),
      statContent: $('statContent'),
      statBytes: $('statBytes'),
      statScan: $('statScan'),
      scanProgress: $('scanProgress'),
      scanProgressText: $('scanProgressText'),
      btnScan: $('btnScan'),
      btnCancelScan: $('btnCancelScan'),
      searchInput: $('searchInput'),
      btnClear: $('btnClear'),
      modeTabs: $('modeTabs'),
      resultMeta: $('resultMeta'),
      results: $('results'),
      btnMore: $('btnMore'),
      toast: $('toast')
    };
    if (!invoke) {
      els.results.innerHTML = '<div class="hero-empty"><div class="hero-icon">⚠️</div>' +
        '<h2>未连接 Tauri</h2><p>本地搜索需要在 AI Go 应用内打开。</p></div>';
      return;
    }
    bindEvents();
    refreshState();
    runSearch(true);
    els.searchInput.focus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
