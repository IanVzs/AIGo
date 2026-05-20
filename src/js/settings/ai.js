/**
 * AI 模型管理（设置页面）
 *
 * 借鉴 langchain 项目 admin 后台的交互：
 *   - 当前活跃链可视化（主模型 / 备用#N / 降级中）
 *   - 使用统计面板（calls / 成功率 / tokens / 平均耗时）
 *   - 模型卡片网格（含 mini stats + 测试 + 编辑 / 删除 / 设为主 / 备用切换）
 *   - 模态编辑器、链编辑器、Toast 提示
 *
 * 所有 Tauri 调用统一走 SettingsTauri.getApi() 封装，
 * 兼容 settings 页面在 iframe 中加载的场景。
 *
 * 暴露入口：window.SettingsAI.init()
 */
(function (global) {
  'use strict';

  // ---------- 全局状态 ----------
  var state = {
    primaryId: null,
    backupIds: [],
    profiles: [],
    metrics: { items: [], totals: {} },
    loading: false,
    refreshTimer: null,
  };

  // ---------- 工具：DOM 构造 ----------
  function el(tag, attrs) {
    var node = document.createElement(tag);
    var children = Array.prototype.slice.call(arguments, 2);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') node.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k.indexOf('on') === 0 && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'html') node.innerHTML = v;
      else node.setAttribute(k, v);
    });
    children.forEach(function flat(c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) return c.forEach(flat);
      node.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    });
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  // ---------- 工具：格式化 ----------
  function fmtNum(n) {
    if (n == null) return '—';
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e4) return (n / 1e3).toFixed(1) + 'k';
    return String(n);
  }
  function fmtDur(ms) {
    if (!ms) return '0ms';
    if (ms < 1000) return ms + 'ms';
    if (ms < 60000) return (ms / 1000).toFixed(2) + 's';
    return Math.floor(ms / 60000) + 'm ' + Math.floor((ms % 60000) / 1000) + 's';
  }
  function fmtSec(s) {
    s = Math.max(0, Math.floor(s || 0));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60), r = s % 60;
    return r ? m + 'm' + r + 's' : m + 'm';
  }
  function fmtRelTime(iso) {
    if (!iso) return '—';
    var t = new Date(iso).getTime();
    if (isNaN(t)) return iso;
    var diff = (Date.now() - t) / 1000;
    if (diff < 10) return '刚刚';
    if (diff < 60) return Math.floor(diff) + '秒前';
    if (diff < 3600) return Math.floor(diff / 60) + '分钟前';
    if (diff < 86400) return Math.floor(diff / 3600) + '小时前';
    return Math.floor(diff / 86400) + '天前';
  }
  function successRate(s) {
    if (!s || !s.calls) return null;
    return Math.round((s.ok_calls / s.calls) * 1000) / 10;
  }

  // ---------- Toast ----------
  function ensureToastStack() {
    var stack = document.getElementById('ai-toast-stack');
    if (!stack) {
      stack = el('div', { id: 'ai-toast-stack', class: 'ai-toast-stack' });
      document.body.appendChild(stack);
    }
    return stack;
  }
  function toast(msg, kind) {
    kind = kind || 'info';
    var stack = ensureToastStack();
    var t = el('div', { class: 'ai-toast ' + kind }, msg);
    stack.appendChild(t);
    setTimeout(function () {
      t.style.transition = 'opacity 200ms, transform 200ms';
      t.style.opacity = '0';
      t.style.transform = 'translateX(16px)';
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 220);
    }, 2600);
  }

  // ---------- API ----------
  function invoke(cmd, args) {
    if (global.SettingsTauri && typeof global.SettingsTauri.getApi === 'function') {
      var api = global.SettingsTauri.getApi();
      return api.invoke(cmd, args || {});
    }
    var t = global.__TAURI__ || (global.parent && global.parent.__TAURI__);
    if (t && t.core && typeof t.core.invoke === 'function') {
      return t.core.invoke(cmd, args || {});
    }
    return Promise.reject(new Error('Tauri API unavailable'));
  }

  var API = {
    listProfiles: function () { return invoke('get_llm_profiles'); },
    addProfile: function (profile) { return invoke('add_llm_profile', { profile: profile }); },
    updateProfile: function (id, profile) { return invoke('update_llm_profile', { id: id, profile: profile }); },
    removeProfile: function (id) { return invoke('remove_llm_profile', { id: id }); },
    setPrimary: function (id) { return invoke('set_llm_primary', { id: id }); },
    setBackups: function (ids) { return invoke('set_llm_backups', { ids: ids }); },
    metrics: function () { return invoke('get_llm_metrics'); },
    resetMetrics: function () { return invoke('reset_llm_metrics'); },
    testProfile: function (id) { return invoke('test_llm_profile', { id: id }); },
  };

  // ---------- 数据查询辅助 ----------
  function statsFor(id) {
    var it = state.metrics && state.metrics.items.find(function (x) { return x.id === id; });
    return it ? it.stats : null;
  }
  function healthFor(id) {
    var it = state.metrics && state.metrics.items.find(function (x) { return x.id === id; });
    return it ? it.health : null;
  }
  function roleOf(id) {
    if (id === state.primaryId) return { text: '主', cls: 'primary' };
    var idx = state.backupIds.indexOf(id);
    if (idx >= 0) return { text: '备用 #' + (idx + 1), cls: 'backup' };
    return null;
  }

  // ---------- 渲染：活跃链 ----------
  function renderChainPanel() {
    var panel = el('div', { class: 'ai-panel' },
      el('div', { class: 'ai-panel-head' },
        el('h3', null, '当前活跃链'),
        el('div', { class: 'ai-panel-actions' },
          el('button', {
            class: 'ai-btn sm',
            disabled: state.profiles.length === 0,
            onclick: openChainEditor
          }, '调整主备链')
        )
      )
    );

    var row = el('div', { class: 'ai-chain-row' });
    var chain = [];
    if (state.primaryId) chain.push({ id: state.primaryId, role: '主模型', primary: true });
    state.backupIds.forEach(function (bid, i) {
      chain.push({ id: bid, role: '备用 #' + (i + 1), primary: false });
    });

    if (chain.length === 0) {
      row.appendChild(el('div', { class: 'ai-chain-empty' },
        '尚未设置主模型；请先「添加模型」再点「调整主备链」。'));
    } else {
      chain.forEach(function (c, idx) {
        var p = state.profiles.find(function (x) { return x.id === c.id; });
        if (!p) return;
        if (idx > 0) row.appendChild(el('div', { class: 'ai-chain-arrow' }, '→'));
        var h = healthFor(c.id);
        var demoted = !!(h && h.demoted);
        var cls = 'ai-chain-item';
        if (c.primary) cls += ' primary';
        if (demoted) cls += ' demoted';
        row.appendChild(el('div', { class: cls },
          el('div', { class: 'role' }, c.role + (demoted ? ' · 降级中' : '')),
          el('div', { class: 'name' }, p.name),
          el('div', { class: 'model' }, p.model),
          demoted ? el('div', { class: 'demote-tag' },
            '冷却剩余 ' + fmtSec(h.demoted_remaining_sec) +
            ' · 窗口 ' + h.window_sec + 's / 阈值 ' + h.fail_threshold) : null
        ));
      });
    }
    panel.appendChild(row);
    return panel;
  }

  // ---------- 渲染：统计 ----------
  function renderStatsPanel() {
    var t = (state.metrics && state.metrics.totals) || {
      calls: 0, ok_calls: 0, fail_calls: 0,
      input_chars: 0, output_chars: 0,
      input_tokens: 0, output_tokens: 0,
      total_duration_ms: 0
    };
    var rate = t.calls ? (Math.round((t.ok_calls / t.calls) * 1000) / 10) : null;
    var avg = t.calls ? Math.floor(t.total_duration_ms / t.calls) : 0;

    function tile(label, value, sub, cls) {
      return el('div', { class: 'ai-stat-tile' + (cls ? ' ' + cls : '') },
        el('div', { class: 'label' }, label),
        el('div', { class: 'value' }, value, sub ? el('small', null, sub) : null)
      );
    }

    return el('div', { class: 'ai-panel' },
      el('div', { class: 'ai-panel-head' },
        el('h3', null, '使用统计'),
        el('div', { class: 'ai-panel-actions' },
          el('button', {
            class: 'ai-btn sm danger',
            disabled: !t.calls,
            onclick: resetStats
          }, '重置')
        )
      ),
      el('div', { class: 'ai-stat-tiles' },
        tile('总调用', fmtNum(t.calls),
          t.calls ? ('成功 ' + t.ok_calls + ' · 失败 ' + t.fail_calls) : null,
          'accent'),
        tile('成功率', rate == null ? '—' : (rate + '%'),
          null,
          rate != null && rate >= 99 ? 'ok' : ''),
        tile('输入', fmtNum(t.input_chars) + ' 字',
          t.input_tokens ? (fmtNum(t.input_tokens) + ' tokens') : null),
        tile('输出', fmtNum(t.output_chars) + ' 字',
          t.output_tokens ? (fmtNum(t.output_tokens) + ' tokens') : null),
        tile('平均耗时', fmtDur(avg))
      )
    );
  }

  // ---------- 渲染：模型卡片 ----------
  function renderMiniStats(s, h) {
    var chips = el('div', { class: 'ai-mini-stats' });
    if (h && h.demoted) {
      chips.appendChild(el('span', { class: 'ai-chip err' },
        '已降级 · 剩余 ' + fmtSec(h.demoted_remaining_sec)));
    } else if (h && h.recent_failures) {
      chips.appendChild(el('span', { class: 'ai-chip err' },
        '近 ' + h.window_sec + 's 失败 ' + h.recent_failures + '/' + h.fail_threshold));
    }
    if (!s || !s.calls) {
      chips.appendChild(el('span', { class: 'ai-chip idle' }, '暂无调用'));
      return chips;
    }
    var rate = successRate(s);
    var avg = Math.floor(s.total_duration_ms / s.calls);
    chips.appendChild(el('span', { class: 'ai-chip' }, '调用 ' + fmtNum(s.calls) + ' 次'));
    chips.appendChild(el('span', {
      class: 'ai-chip ' + (rate >= 99 ? 'ok' : (rate < 80 ? 'err' : ''))
    }, '成功率 ' + rate + '%'));
    chips.appendChild(el('span', { class: 'ai-chip' },
      '↓ ' + fmtNum(s.input_chars) + ' 字' + (s.input_tokens ? (' / ' + fmtNum(s.input_tokens) + ' tok') : '')));
    chips.appendChild(el('span', { class: 'ai-chip' },
      '↑ ' + fmtNum(s.output_chars) + ' 字' + (s.output_tokens ? (' / ' + fmtNum(s.output_tokens) + ' tok') : '')));
    chips.appendChild(el('span', { class: 'ai-chip' }, '均 ' + fmtDur(avg)));
    if (s.last_used_at) chips.appendChild(el('span', { class: 'ai-chip' }, '最近 ' + fmtRelTime(s.last_used_at)));
    return chips;
  }

  function renderProfileCard(p) {
    var role = roleOf(p.id);
    var card = el('div', { class: 'ai-card' });

    var badges = el('div', { class: 'badges' });
    if (role) badges.appendChild(el('span', { class: 'ai-badge ' + role.cls }, role.text));

    card.appendChild(el('div', { class: 'top' },
      el('div', null,
        el('div', { class: 'title' }, p.name, el('small', null, p.id))
      ),
      badges
    ));

    card.appendChild(el('div', { class: 'kv' },
      el('b', null, '模型'), el('span', null, p.model),
      el('b', null, 'Base'), el('span', null, p.base_url),
      el('b', null, 'API Key'), el('span', null, p.api_key_masked || '—')
    ));

    if (p.note) card.appendChild(el('div', { class: 'note' }, '备注: ' + p.note));

    card.appendChild(renderMiniStats(statsFor(p.id), healthFor(p.id)));

    var testBox = el('div', { class: 'ai-test-result', style: { display: 'none' } });
    card.appendChild(testBox);

    var actions = el('div', { class: 'actions' });
    if (p.id !== state.primaryId) {
      actions.appendChild(el('button', {
        class: 'ai-btn sm',
        onclick: function () { setAsPrimary(p.id); }
      }, '设为主模型'));
    }
    if (p.id !== state.primaryId && state.backupIds.indexOf(p.id) < 0) {
      actions.appendChild(el('button', {
        class: 'ai-btn sm',
        onclick: function () { addAsBackup(p.id); }
      }, '加入备用'));
    }
    if (state.backupIds.indexOf(p.id) >= 0) {
      actions.appendChild(el('button', {
        class: 'ai-btn sm',
        onclick: function () { removeFromBackup(p.id); }
      }, '移出备用'));
    }
    actions.appendChild(el('button', {
      class: 'ai-btn sm',
      onclick: function () { testConnection(p.id, testBox); }
    }, '测试'));
    actions.appendChild(el('button', {
      class: 'ai-btn sm',
      onclick: function () { openProfileEditor(p); }
    }, '编辑'));
    actions.appendChild(el('button', {
      class: 'ai-btn sm danger',
      onclick: function () { deleteProfile(p); }
    }, '删除'));

    card.appendChild(actions);
    return card;
  }

  // ---------- 主渲染 ----------
  function render() {
    var root = document.getElementById('ai-root');
    if (!root) return;
    clear(root);

    if (state.loading && state.profiles.length === 0) {
      root.appendChild(el('div', { class: 'ai-empty' },
        el('span', { class: 'ai-spin' }), ' 正在加载…'));
      return;
    }

    root.appendChild(renderChainPanel());
    root.appendChild(renderStatsPanel());

    var head = el('div', {
      style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '4px 2px' }
    },
      el('div', { style: { color: 'var(--text-secondary)', fontSize: '13px' } },
        '已配置模型 ', el('span', { style: { color: 'var(--text-muted)' } }, '共 ' + state.profiles.length + ' 个')
      ),
      el('div', { style: { display: 'flex', gap: '8px' } },
        el('button', { class: 'ai-btn sm', onclick: refresh }, '刷新'),
        el('button', { class: 'ai-btn primary', onclick: function () { openProfileEditor(); } }, '+ 新增模型')
      )
    );
    root.appendChild(head);

    if (state.profiles.length === 0) {
      root.appendChild(el('div', { class: 'ai-empty' },
        el('h4', null, '尚未配置任何模型'),
        el('div', null, '点击右上「+ 新增模型」开始配置；支持主备链与失败自动切换。')
      ));
    } else {
      var grid = el('div', { class: 'ai-grid' });
      state.profiles.forEach(function (p) { grid.appendChild(renderProfileCard(p)); });
      root.appendChild(grid);
    }
  }

  // ---------- 拉取数据 ----------
  async function refresh() {
    state.loading = true;
    try {
      var resp = await Promise.all([API.listProfiles(), API.metrics()]);
      var data = resp[0];
      var metrics = resp[1];
      state.primaryId = data.primary_id;
      state.backupIds = data.backup_ids || [];
      state.profiles = data.profiles || [];
      state.metrics = metrics || { items: [], totals: {} };
    } catch (e) {
      toast('加载 AI 配置失败: ' + (e && e.message ? e.message : e), 'err');
    } finally {
      state.loading = false;
      render();
    }
  }

  // ---------- 操作 ----------
  async function setAsPrimary(id) {
    try {
      await API.setPrimary(id);
      // 设为主后从备用链里剔除自己
      var backups = state.backupIds.filter(function (x) { return x !== id; });
      await API.setBackups(backups);
      toast('已切换主模型', 'ok');
      await refresh();
    } catch (e) { toast('切换失败: ' + (e.message || e), 'err'); }
  }

  async function addAsBackup(id) {
    try {
      var backups = state.backupIds.slice();
      if (backups.indexOf(id) < 0) backups.push(id);
      await API.setBackups(backups);
      toast('已加入备用链', 'ok');
      await refresh();
    } catch (e) { toast('操作失败: ' + (e.message || e), 'err'); }
  }

  async function removeFromBackup(id) {
    try {
      var backups = state.backupIds.filter(function (x) { return x !== id; });
      await API.setBackups(backups);
      toast('已移出备用链', 'ok');
      await refresh();
    } catch (e) { toast('操作失败: ' + (e.message || e), 'err'); }
  }

  async function deleteProfile(p) {
    if (!confirm('确定删除模型「' + p.name + '」？此操作不可撤销。')) return;
    try {
      await API.removeProfile(p.id);
      toast('已删除', 'ok');
      await refresh();
    } catch (e) { toast('删除失败: ' + (e.message || e), 'err'); }
  }

  async function testConnection(id, box) {
    box.style.display = 'block';
    box.className = 'ai-test-result loading';
    clear(box);
    box.appendChild(el('span', { class: 'ai-spin' }));
    box.appendChild(document.createTextNode(' 测试中…'));
    try {
      var r = await API.testProfile(id);
      if (r.ok) {
        box.className = 'ai-test-result ok';
        box.textContent = '✓ 连通 · ' + r.latency_ms + 'ms · ' + (r.reply || '(无回复)');
      } else {
        box.className = 'ai-test-result err';
        box.textContent = '✗ 失败 · ' + (r.error || '未知错误');
      }
    } catch (e) {
      box.className = 'ai-test-result err';
      box.textContent = '请求失败: ' + (e.message || e);
    }
    refresh();
  }

  async function resetStats() {
    if (!confirm('确定清零所有 AI 使用统计？此操作不可撤销。')) return;
    try {
      await API.resetMetrics();
      toast('已重置', 'ok');
      await refresh();
    } catch (e) { toast('重置失败: ' + (e.message || e), 'err'); }
  }

  // ---------- 模态：编辑模型 ----------
  function openModal(builder) {
    var backdrop = el('div', { class: 'ai-modal-backdrop' });
    var modal = el('div', { class: 'ai-modal' });
    backdrop.appendChild(modal);
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) backdrop.remove();
    });
    document.body.appendChild(backdrop);
    builder(modal, function close() { backdrop.remove(); });
  }

  function openProfileEditor(existing) {
    var isEdit = !!existing;
    openModal(function (modal, close) {
      var fields = {
        name: el('input', { type: 'text', placeholder: '例：DeepSeek V3' }),
        model: el('input', { type: 'text', placeholder: '例：deepseek-chat / gpt-4o' }),
        base_url: el('input', { type: 'text', placeholder: 'https://api.deepseek.com/v1' }),
        api_key: el('input', { type: 'password', placeholder: isEdit ? '留空则保留原 Key' : 'sk-...' }),
        temperature: el('input', { type: 'number', step: '0.1', min: '0', max: '2', value: '0.1' }),
        top_p: el('input', { type: 'number', step: '0.05', min: '0', max: '1', value: '0.95' }),
        max_tokens: el('input', { type: 'number', step: '1', min: '1', placeholder: '留空：不限制' }),
        timeout_secs: el('input', { type: 'number', step: '1', min: '1', value: '60' }),
        note: el('textarea', { placeholder: '可选备注' }),
      };
      if (existing) {
        fields.name.value = existing.name || '';
        fields.model.value = existing.model || '';
        fields.base_url.value = existing.base_url || '';
        fields.temperature.value = existing.temperature != null ? existing.temperature : 0.1;
        fields.top_p.value = existing.top_p != null ? existing.top_p : 0.95;
        if (existing.max_tokens) fields.max_tokens.value = existing.max_tokens;
        fields.timeout_secs.value = existing.timeout_secs || 60;
        fields.note.value = existing.note || '';
      }

      var save = el('button', { class: 'ai-btn primary' }, isEdit ? '保存' : '创建');
      save.onclick = async function () {
        var name = fields.name.value.trim();
        var model = fields.model.value.trim();
        var base_url = fields.base_url.value.trim();
        var api_key = fields.api_key.value;
        if (!name || !model || !base_url) {
          return toast('名称 / 模型 / Base URL 不能为空', 'err');
        }
        if (!isEdit && !api_key) {
          return toast('首次创建必须填写 API Key', 'err');
        }

        var profile = {
          id: existing ? existing.id : ('llm_' + Date.now().toString(36)),
          name: name,
          model: model,
          base_url: base_url,
          api_key: api_key,
          temperature: parseFloat(fields.temperature.value) || 0,
          top_p: parseFloat(fields.top_p.value) || 0,
          max_tokens: fields.max_tokens.value ? parseInt(fields.max_tokens.value, 10) : null,
          timeout_secs: fields.timeout_secs.value ? parseInt(fields.timeout_secs.value, 10) : 60,
          note: fields.note.value.trim(),
        };
        save.disabled = true;
        try {
          if (isEdit) {
            await API.updateProfile(existing.id, profile);
            toast('已保存', 'ok');
          } else {
            await API.addProfile(profile);
            toast('已创建', 'ok');
          }
          close();
          await refresh();
        } catch (e) {
          toast('保存失败: ' + (e.message || e), 'err');
          save.disabled = false;
        }
      };

      modal.appendChild(el('h3', null, isEdit ? '编辑模型' : '新增模型'));
      modal.appendChild(el('p', { class: 'sub' },
        isEdit ? ('ID: ' + existing.id) : '填写模型连接信息，后续可随时修改。'));
      modal.appendChild(el('div', { class: 'field' }, el('label', null, '名称'), fields.name));
      modal.appendChild(el('div', { class: 'field' }, el('label', null, '模型 ID'), fields.model));
      modal.appendChild(el('div', { class: 'field' }, el('label', null, 'Base URL'), fields.base_url));
      modal.appendChild(el('div', { class: 'field' }, el('label', null, 'API Key'), fields.api_key));
      modal.appendChild(el('div', { class: 'row-2' },
        el('div', { class: 'field' }, el('label', null, 'Temperature'), fields.temperature),
        el('div', { class: 'field' }, el('label', null, 'Top P'), fields.top_p)
      ));
      modal.appendChild(el('div', { class: 'row-2' },
        el('div', { class: 'field' },
          el('label', null, 'Max Tokens'), fields.max_tokens,
          el('div', { class: 'hint' }, '留空则使用服务端默认值')
        ),
        el('div', { class: 'field' }, el('label', null, '超时（秒）'), fields.timeout_secs)
      ));
      modal.appendChild(el('div', { class: 'field' }, el('label', null, '备注'), fields.note));
      modal.appendChild(el('div', { class: 'footer' },
        el('button', { class: 'ai-btn', onclick: close }, '取消'),
        save
      ));
      setTimeout(function () { fields.name.focus(); }, 0);
    });
  }

  // ---------- 模态：调整主备链 ----------
  function openChainEditor() {
    openModal(function (modal, close) {
      modal.appendChild(el('h3', null, '调整主备链'));
      modal.appendChild(el('p', { class: 'sub' },
        '为每个模型设置角色：主模型 / 备用#N / 不参与。备用链按顺序失败回退。'));

      var assignments = {};
      state.profiles.forEach(function (p) {
        if (p.id === state.primaryId) assignments[p.id] = 'primary';
        else if (state.backupIds.indexOf(p.id) >= 0) {
          assignments[p.id] = 'backup-' + (state.backupIds.indexOf(p.id) + 1);
        } else {
          assignments[p.id] = 'off';
        }
      });

      var maxBackups = Math.max(state.backupIds.length + 1, 4);
      var listWrap = el('div', { class: 'ai-chain-editor' });

      state.profiles.forEach(function (p) {
        var row = el('div', { class: 'row' });
        if (assignments[p.id] === 'primary') row.classList.add('primary');

        var select = el('select');
        var opts = [{ v: 'off', l: '不参与' }, { v: 'primary', l: '主模型' }];
        for (var i = 1; i <= maxBackups; i++) opts.push({ v: 'backup-' + i, l: '备用 #' + i });
        opts.forEach(function (o) {
          var op = el('option', { value: o.v }, o.l);
          if (o.v === assignments[p.id]) op.selected = true;
          select.appendChild(op);
        });
        select.onchange = function () {
          var newRole = select.value;
          // 主模型唯一性：清掉其他选中的 primary
          if (newRole === 'primary') {
            Object.keys(assignments).forEach(function (k) {
              if (assignments[k] === 'primary' && k !== p.id) assignments[k] = 'off';
            });
          }
          assignments[p.id] = newRole;
          // 重渲染（简单刷新整个 modal）
          close();
          openChainEditorWith(assignments);
        };

        row.appendChild(el('div', null,
          el('div', { class: 'name' }, p.name),
          el('div', { class: 'model' }, p.model)
        ));
        row.appendChild(select);
        listWrap.appendChild(row);
      });

      modal.appendChild(listWrap);

      var saveBtn = el('button', { class: 'ai-btn primary' }, '保存');
      saveBtn.onclick = async function () {
        var primary = null;
        var backups = [];
        Object.keys(assignments).forEach(function (id) {
          if (assignments[id] === 'primary') primary = id;
        });
        // 收集备用，按 #N 顺序排序
        var backupPairs = [];
        Object.keys(assignments).forEach(function (id) {
          var v = assignments[id];
          if (v && v.indexOf('backup-') === 0) {
            backupPairs.push({ id: id, n: parseInt(v.slice(7), 10) });
          }
        });
        backupPairs.sort(function (a, b) { return a.n - b.n; });
        backups = backupPairs.map(function (x) { return x.id; });

        saveBtn.disabled = true;
        try {
          await API.setPrimary(primary);
          await API.setBackups(backups);
          toast('已更新主备链', 'ok');
          close();
          await refresh();
        } catch (e) {
          toast('保存失败: ' + (e.message || e), 'err');
          saveBtn.disabled = false;
        }
      };

      modal.appendChild(el('div', { class: 'footer' },
        el('button', { class: 'ai-btn', onclick: close }, '取消'),
        saveBtn
      ));
    });
  }

  // 用已有 assignments 重开（用于切换 select 后保留状态）
  function openChainEditorWith(prev) {
    openModal(function (modal, close) {
      modal.appendChild(el('h3', null, '调整主备链'));
      modal.appendChild(el('p', { class: 'sub' },
        '为每个模型设置角色：主模型 / 备用#N / 不参与。'));
      var assignments = Object.assign({}, prev);
      var maxBackups = Math.max(state.backupIds.length + 1, 4);
      var listWrap = el('div', { class: 'ai-chain-editor' });

      state.profiles.forEach(function (p) {
        var row = el('div', { class: 'row' });
        if (assignments[p.id] === 'primary') row.classList.add('primary');
        var select = el('select');
        var opts = [{ v: 'off', l: '不参与' }, { v: 'primary', l: '主模型' }];
        for (var i = 1; i <= maxBackups; i++) opts.push({ v: 'backup-' + i, l: '备用 #' + i });
        opts.forEach(function (o) {
          var op = el('option', { value: o.v }, o.l);
          if (o.v === assignments[p.id]) op.selected = true;
          select.appendChild(op);
        });
        select.onchange = function () {
          var newRole = select.value;
          if (newRole === 'primary') {
            Object.keys(assignments).forEach(function (k) {
              if (assignments[k] === 'primary' && k !== p.id) assignments[k] = 'off';
            });
          }
          assignments[p.id] = newRole;
          close();
          openChainEditorWith(assignments);
        };

        row.appendChild(el('div', null,
          el('div', { class: 'name' }, p.name),
          el('div', { class: 'model' }, p.model)
        ));
        row.appendChild(select);
        listWrap.appendChild(row);
      });
      modal.appendChild(listWrap);

      var saveBtn = el('button', { class: 'ai-btn primary' }, '保存');
      saveBtn.onclick = async function () {
        var primary = null;
        var backupPairs = [];
        Object.keys(assignments).forEach(function (id) {
          if (assignments[id] === 'primary') primary = id;
          var v = assignments[id];
          if (v && v.indexOf('backup-') === 0) {
            backupPairs.push({ id: id, n: parseInt(v.slice(7), 10) });
          }
        });
        backupPairs.sort(function (a, b) { return a.n - b.n; });
        var backups = backupPairs.map(function (x) { return x.id; });

        saveBtn.disabled = true;
        try {
          await API.setPrimary(primary);
          await API.setBackups(backups);
          toast('已更新主备链', 'ok');
          close();
          await refresh();
        } catch (e) {
          toast('保存失败: ' + (e.message || e), 'err');
          saveBtn.disabled = false;
        }
      };

      modal.appendChild(el('div', { class: 'footer' },
        el('button', { class: 'ai-btn', onclick: close }, '取消'),
        saveBtn
      ));
    });
  }

  // ---------- 初始化 ----------
  function init() {
    if (!document.getElementById('ai-root')) return;
    refresh();
    // 每 15s 自动刷新一次指标 + 健康度（成本极低）
    if (state.refreshTimer) clearInterval(state.refreshTimer);
    state.refreshTimer = setInterval(function () {
      if (document.visibilityState !== 'hidden') refresh();
    }, 15000);
  }

  global.SettingsAI = { init: init, refresh: refresh };
})(window);
