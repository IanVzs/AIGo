/**
 * 大模型测试台
 * 依赖 Tauri invoke；流式通过 window.__TAURI__.core.Channel。
 * 供应商 / 协议配置由后端命令管理，API Key 只在后端留存。
 */
(function (global) {
  'use strict';

  // Tauri 的 Channel 回调是在顶层窗口执行的，iframe 内必须优先使用父窗口的 __TAURI__，
  // 否则回调注册在 iframe 里，后端 Channel 消息永远送不到。
  var parentTauri = null;
  try {
    if (global.parent && global.parent !== global) parentTauri = global.parent.__TAURI__ || null;
  } catch (e) { parentTauri = null; }
  var T = parentTauri || global.__TAURI__;
  if (!T) { console.error('[llm-test] Tauri API 不可用'); return; }
  var invoke = T.core.invoke;
  var Channel = T.core.Channel;
  var convertFileSrc = T.core.convertFileSrc || function (p) { return p; };
  function fileUrl(p) { return convertFileSrc(p); }

  var TYPES = [
    { id: 'text', label: '文本' },
    { id: 'image', label: '图片' },
    { id: 'video', label: '视频' },
    { id: 'audio', label: '音频' },
    { id: 'embedding', label: 'Embedding' }
  ];

  var state = {
    providers: [],
    protocols: [],
    providerId: null,
    modelQuery: '',
    model: null,
    type: 'text',
    protocolId: 'chat_completions',
    streaming: true,
    chunks: [],
    videoRounds: [],
    videoTaskKey: null
  };

  // ---------- 工具 ----------
  function $(id) { return document.getElementById(id); }
  function el(tag, attrs) {
    var n = document.createElement(tag);
    var kids = Array.prototype.slice.call(arguments, 2);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k === 'html') n.innerHTML = v;
      else if (k.indexOf('on') === 0 && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
      else n.setAttribute(k, v);
    });
    kids.forEach(function add(c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) return c.forEach(add);
      n.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    });
    return n;
  }
  function clear(n) { while (n && n.firstChild) n.removeChild(n.firstChild); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function toast(msg, kind) {
    kind = kind || 'info';
    var stack = $('toast-stack');
    var t = el('div', { class: 'toast ' + kind, text: msg });
    stack.appendChild(t);
    setTimeout(function () {
      t.style.transition = 'opacity .2s, transform .2s';
      t.style.opacity = '0'; t.style.transform = 'translateX(14px)';
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 220);
    }, 2800);
  }
  function provider() { return state.providers.find(function (p) { return p.id === state.providerId; }); }
  function protocol() { return state.protocols.find(function (p) { return p.id === state.protocolId; }); }
  function activeModel() { return state.model; }

  function openModal(builder) {
    var root = $('modal-root');
    clear(root);
    var backdrop = el('div', { class: 'modal-backdrop' });
    var modal = el('div', { class: 'modal' });
    backdrop.appendChild(modal);
    backdrop.addEventListener('click', function (e) { if (e.target === backdrop) clear(root); });
    root.appendChild(backdrop);
    builder(modal, function close() { clear(root); });
  }

  // ---------- 供应商 ----------
  function renderProviders() {
    var list = $('prov-list');
    clear(list);
    $('prov-count').textContent = state.providers.length;
    if (!state.providers.length) {
      list.appendChild(el('div', { class: 'empty', text: '还没有供应商，点右上角新增' }));
      return;
    }
    state.providers.forEach(function (p) {
      var proto = state.protocols.find(function (x) { return x.id === p.protocol; });
      var card = el('div', { class: 'prov' + (p.id === state.providerId ? ' active' : ''), onclick: function () { selectProvider(p.id); } },
        el('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'flex-start' } },
          el('div', { class: 'row', style: { gap: '6px', minWidth: '0', flexWrap: 'wrap' } },
            el('span', { class: 'name', text: p.name }),
            el('span', { class: 'badge', text: proto ? proto.name.split(' ')[0] : p.protocol })
          ),
          el('div', { class: 'prov-actions' },
            el('button', {
              class: 'btn sm', title: '编辑供应商', text: '编辑',
              onclick: function (e) { e.stopPropagation(); openProviderEditor(p); }
            }),
            el('button', {
              class: 'btn sm danger', title: '删除供应商', text: '删除',
              onclick: function (e) { e.stopPropagation(); confirmRemoveProvider(p); }
            })
          )
        ),
        el('div', { class: 'meta', text: p.base_url }),
        el('div', { class: 'meta', text: p.api_key_masked })
      );
      list.appendChild(card);
    });
  }

  function confirmRemoveProvider(p) {
    if (!window.confirm('确定删除供应商「' + p.name + '」？\n已拉取的模型缓存也会一并删除，此操作不可恢复。')) return;
    invoke('llm_test_remove_provider', { id: p.id }).then(function () {
      toast('已删除', 'ok');
      if (state.providerId === p.id) { state.providerId = null; state.model = null; }
      loadProviders();
    }).catch(function (e) { toast('删除失败: ' + (e.message || e), 'err'); });
  }

  function selectProvider(id) {
    state.providerId = id;
    state.model = null;
    state.modelQuery = '';
    var ms = $('model-search');
    if (ms) ms.value = '';
    var p = provider();
    if (p) state.protocolId = p.protocol || 'chat_completions';
    renderProviders();
    renderModels();
    renderProtocols();
    renderForm();
    $('cur-model').textContent = '未选择模型';
  }

  function openProviderEditor(existing) {
    openModal(function (modal, close) {
      var isEdit = !!existing;
      var f = {
        name: el('input', { type: 'text', placeholder: '例：DeepSeek' }),
        base: el('input', { type: 'text', placeholder: 'https://api.deepseek.com/v1' }),
        key: el('input', { type: 'password', placeholder: isEdit ? '留空则保留原 Key' : 'sk-...' }),
        note: el('textarea', { placeholder: '可选备注' })
      };
      if (existing) {
        f.name.value = existing.name || '';
        f.base.value = existing.base_url || '';
        f.note.value = existing.note || '';
      }
      function save() {
        var name = f.name.value.trim(), base = f.base.value.trim(), key = f.key.value;
        if (!name || !base) return toast('名称与 Base URL 不能为空', 'err');
        if (!isEdit && !key) return toast('新增供应商必须填写 API Key', 'err');
        var p = {
          id: existing ? existing.id : '',
          name: name, base_url: base, api_key: key, note: f.note.value.trim(),
          protocol: existing ? (existing.protocol || 'chat_completions') : 'chat_completions',
          models: existing ? existing.models : []
        };
        var cmd = isEdit ? 'llm_test_update_provider' : 'llm_test_add_provider';
        var args = isEdit ? { id: existing.id, provider: p } : { provider: p };
        var btn = modal.querySelector('.save-btn');
        btn.disabled = true;
        invoke(cmd, args).then(function () {
          toast(isEdit ? '已保存' : '已新增', 'ok');
          close();
          loadProviders();
        }).catch(function (e) { toast('保存失败: ' + (e.message || e), 'err'); btn.disabled = false; });
      }
      modal.appendChild(el('h3', { text: isEdit ? '编辑供应商' : '新增供应商' }));
      modal.appendChild(el('p', { class: 'sub', text: 'API Key 仅存后端，前端只显示脱敏值' }));
      modal.appendChild(el('label', { class: 'lbl', text: '供应商名称' })); modal.appendChild(f.name);
      modal.appendChild(el('label', { class: 'lbl', text: 'Base URL' })); modal.appendChild(f.base);
      modal.appendChild(el('div', { class: 'hint', text: 'OpenAI 兼容类一般填到 /v1；Gemini 填到 /v1beta。协议在测试区按模型类型选择。' }));
      modal.appendChild(el('label', { class: 'lbl', text: 'API Key' })); modal.appendChild(f.key);
      if (isEdit && existing.api_key_masked) {
        modal.appendChild(el('div', { class: 'hint', text: '当前 Key：' + existing.api_key_masked + '（输入新 Key 即替换，留空保留原值）' }));
      }
      modal.appendChild(el('label', { class: 'lbl', text: '备注' })); modal.appendChild(f.note);
      modal.appendChild(el('div', { class: 'footer' },
        el('button', { class: 'btn', onclick: close, text: '取消' }),
        el('button', { class: 'btn primary save-btn', onclick: save, text: isEdit ? '保存' : '创建' })
      ));
      setTimeout(function () { f.name.focus(); }, 0);
    });
  }

  function loadProviders() {
    return invoke('llm_test_list_providers').then(function (list) {
      state.providers = list;
      if (state.providerId && !list.find(function (p) { return p.id === state.providerId; })) {
        state.providerId = null; state.model = null;
      }
      if (!state.providerId && list.length) state.providerId = list[0].id;
      var p = provider();
      if (p) state.protocolId = p.protocol || 'chat_completions';
      renderProviders();
      renderModels();
      renderProtocols();
      renderForm();
    }).catch(function (e) { toast('加载供应商失败: ' + (e.message || e), 'err'); });
  }

  // ---------- 模型 ----------
  function renderModels() {
    var list = $('model-list');
    clear(list);
    var p = provider();
    $('model-provider').textContent = p ? '· ' + p.name : '';
    var all = (p && p.models) ? p.models : [];
    var q = String(state.modelQuery || '').trim().toLowerCase();
    var shown = !q ? all : all.filter(function (m) {
      var typeLabel = TYPES.find(function (t) { return t.id === m.type; });
      var hay = (String(m.id || '') + ' ' + String(m.type || '') + ' ' + (typeLabel ? typeLabel.label : '')).toLowerCase();
      return hay.indexOf(q) !== -1;
    });
    $('fetch-status').textContent = all.length ? ('共 ' + all.length + ' 个' + (q ? ' · 匹配 ' + shown.length + ' 个' : '') + ' · 缓存于本地') : '';
    if (!p) { list.appendChild(el('div', { class: 'empty', text: '请先选择供应商' })); return; }
    if (!all.length) { list.appendChild(el('div', { class: 'empty', text: '点上方按钮拉取模型列表' })); return; }
    if (!shown.length) { list.appendChild(el('div', { class: 'empty', text: '没有匹配「' + state.modelQuery.trim() + '」的模型' })); return; }
    shown.forEach(function (m) {
      var typeLabel = TYPES.find(function (t) { return t.id === m.type; });
      var card = el('div', {
        class: 'model-row' + (state.model && state.model.id === m.id ? ' active' : ''),
        onclick: function () { selectModel(m); }
      },
        el('span', { class: 'mid', text: m.id }),
        el('span', { class: 'badge', text: typeLabel ? typeLabel.label : m.type }),
        el('button', {
          class: 'btn sm danger', title: '从列表移除', text: '×',
          onclick: function (e) { e.stopPropagation(); removeModel(m); }
        })
      );
      list.appendChild(card);
    });
  }

  function persistModels() {
    var p = provider();
    if (!p) return Promise.resolve();
    return invoke('llm_test_save_models', { id: p.id, models: p.models || [] }).then(function () {
      $('fetch-status').textContent = '共 ' + (p.models ? p.models.length : 0) + ' 个 · 本地已保存';
    }).catch(function (e) { toast('保存模型列表失败: ' + (e.message || e), 'err'); });
  }

  function addManualModel() {
    var p = provider();
    if (!p) return toast('请先选择供应商', 'err');
    openModal(function (modal, close) {
      var typeSel = el('select');
      TYPES.forEach(function (t) { typeSel.appendChild(el('option', { value: t.id, text: t.label })); });
      var idInput = el('input', { type: 'text', class: 'mono', placeholder: '如 wan3.0-video / deepseek-chat', spellcheck: 'false' });
      function submit() {
        var id = idInput.value.trim();
        if (!id) return toast('请输入模型 ID', 'err');
        p.models = p.models || [];
        if (p.models.some(function (m) { return m.id === id; })) return toast('该模型已在列表中', 'err');
        var type = typeSel.value || 'text';
        p.models.push({ id: id, type: type, fetched_at: new Date().toISOString(), name: '' });
        invoke('llm_test_save_models', { id: p.id, models: p.models }).then(function () {
          toast('已添加模型 ' + id, 'ok');
          close();
          renderModels();
          $('fetch-status').textContent = '共 ' + p.models.length + ' 个 · 本地已保存';
        }).catch(function (e) { toast('保存模型列表失败: ' + (e.message || e), 'err'); });
      }
      modal.appendChild(el('h3', { text: '手动添加模型' }));
      modal.appendChild(el('p', { class: 'sub', text: '供应商：' + p.name + '（API 返回列表与实际支持不一致时可手动补充）' }));
      modal.appendChild(el('label', { class: 'lbl', text: '模型 ID' }));
      modal.appendChild(idInput);
      modal.appendChild(el('label', { class: 'lbl', text: '模型类型' }));
      modal.appendChild(typeSel);
      idInput.onkeydown = function (e) { if (e.key === 'Enter') submit(); };
      modal.appendChild(el('div', { class: 'footer' },
        el('button', { class: 'btn', text: '取消', onclick: close }),
        el('button', { class: 'btn primary', text: '添加', onclick: submit })
      ));
      setTimeout(function () { idInput.focus(); }, 0);
    });
  }

  function removeModel(m) {
    var p = provider();
    if (!p) return;
    if (!window.confirm('从模型列表移除「' + m.id + '」？')) return;
    p.models = (p.models || []).filter(function (x) { return x.id !== m.id; });
    if (state.model && state.model.id === m.id) {
      state.model = null;
      $('cur-model').textContent = '未选择模型';
    }
    renderModels();
    persistModels();
  }

  function selectModel(m) {
    state.model = m;
    state.type = m.type || 'text';
    state.chunks = [];
    state.videoRounds = [];
    $('cur-model').textContent = m.id;
    renderModels();
    renderTypeTabs();
    renderProtocols();
    renderForm();
    $('result-area').textContent = '等待发送测试…';
    clear($('result-chips'));
    clear($('raw-box'));
    $('video-card').style.display = state.type === 'video' ? '' : 'none';
    $('chunks-details').style.display = 'none';
    updateTypeVisibility();
  }

  // 协议切换与流式只对文本类型有意义，其它类型隐藏
  function updateTypeVisibility() {
    var isText = state.type === 'text';
    // 离开视频类型时清掉 Kling 自动写入的路径覆盖，避免影响其他类型的请求地址
    if (state.type !== 'video' && state._klingAutoPath) {
      var rp = $('req-path');
      if (rp && /^\/(text-to-video|image-to-video|omni-video|motion-control)\/kling-/.test(rp.value.trim())) {
        rp.value = '';
        state._klingAutoPath = false;
        updateRequestPreview();
      }
    }
    // 协议栏对所有类型可见：按当前模型类型筛选出适用协议（文本/视频/图像…）
    $('proto-row').style.display = '';
    $('stream-label').style.display = isText ? '' : 'none';
    $('chk-stream').disabled = !isText;
  }

  function fetchModels() {
    var p = provider();
    if (!p) return toast('请先选择供应商', 'err');
    var btn = $('btn-fetch-models');
    btn.disabled = true;
    $('fetch-status').innerHTML = '<span class="spinner"></span>拉取中…';
    invoke('llm_test_fetch_models', { providerId: p.id, protocolId: state.protocolId })
      .then(function (r) {
        if (!r.ok) {
          showFetchFailure(r.error, r.raw);
          return toast('拉取模型失败，可点「查看详细返回」', 'err');
        }
        state.lastFetchError = null;
        // 合并：保留已存在模型的类型（可能是手动改过的）以及 API 未返回的手动模型
        var oldMap = {};
        (p.models || []).forEach(function (m) { oldMap[m.id] = m; });
        var seen = {};
        var merged = r.models.map(function (m) {
          seen[m.id] = true;
          var old = oldMap[m.id];
          return old ? { id: m.id, type: old.type || m.type, fetched_at: m.fetched_at, name: m.name || old.name || '' } : m;
        });
        (p.models || []).forEach(function (m) {
          if (!seen[m.id]) merged.push(m);
        });
        return invoke('llm_test_save_models', { id: p.id, models: merged }).then(function () {
          p.models = merged;
          toast('已拉取 ' + r.models.length + ' 个模型' + (merged.length > r.models.length ? '，并保留 ' + (merged.length - r.models.length) + ' 个已有/手动模型' : ''), 'ok');
          renderModels();
          $('fetch-status').textContent = '共 ' + merged.length + ' 个 · 刚刚拉取';
        });
      })
      .catch(function (e) {
        var msg = e && e.message ? e.message : String(e);
        showFetchFailure(msg, '');
        toast('拉取模型出错，可点「查看详细返回」', 'err');
      })
      .finally(function () { btn.disabled = false; });
  }

  function showFetchFailure(error, raw) {
    state.lastFetchError = { error: error || '未知错误', raw: raw || '' };
    var box = $('fetch-status');
    clear(box);
    var shortErr = String(error || '未知错误').replace(/\s+/g, ' ');
    if (shortErr.length > 60) shortErr = shortErr.slice(0, 60) + '…';
    box.appendChild(el('span', { style: { color: 'var(--error-color, #ef4444)' }, text: '拉取失败: ' + shortErr + ' ' }));
    box.appendChild(el('button', {
      class: 'btn sm', style: { padding: '1px 6px', fontSize: '10px' },
      text: '查看详细返回',
      onclick: function () { openFetchErrorModal(); }
    }));
  }

  function openFetchErrorModal() {
    var info = state.lastFetchError || { error: '未知错误', raw: '' };
    openModal(function (modal, close) {
      modal.appendChild(el('h3', { text: '拉取模型失败 · 详细返回' }));
      modal.appendChild(el('div', {
        style: { color: 'var(--error-color, #ef4444)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12px', lineHeight: '1.6' },
        text: info.error || '未知错误'
      }));
      modal.appendChild(el('div', { class: 'lbl', style: { marginTop: '12px' }, text: '原始返回' }));
      modal.appendChild(el('div', {
        class: 'json-box',
        style: { minHeight: '140px', maxHeight: '44vh', whiteSpace: 'pre-wrap', wordBreak: 'break-all' },
        text: info.raw || '（无响应内容：可能是网络错误、地址无法访问或协议不支持拉取）'
      }));
      modal.appendChild(el('p', { class: 'hint', text: '完整请求与响应同时记录在后端日志 app.log（顶栏「后端日志」可查看）。' }));
      modal.appendChild(el('div', { class: 'footer' },
        el('button', { class: 'btn sm', text: '复制错误', onclick: function () { copy(info.error || ''); } }),
        el('button', { class: 'btn sm', text: '复制原始返回', onclick: function () { copy(info.raw || ''); } }),
        el('button', { class: 'btn primary', text: '关闭', onclick: close })
      ));
    });
  }

  // ---------- 协议 ----------
  // 协议按分类严格匹配当前模型类型（Chat Completions 仅文本，不再作为通用协议）
  function protocolListForType(type) {
    return state.protocols.filter(function (p) { return (p.category || 'text') === type; });
  }

  function ensureProtocolForType() {
    var list = protocolListForType(state.type);
    if (!list.some(function (p) { return p.id === state.protocolId; })) {
      state.protocolId = list.length ? list[0].id : '';
    }
  }

  function renderProtocols() {
    var sel = $('proto-select');
    clear(sel);
    var list = protocolListForType(state.type);
    if (!list.some(function (p) { return p.id === state.protocolId; })) {
      state.protocolId = list.length ? list[0].id : '';
    }
    if (!list.length) {
      sel.appendChild(el('option', { value: '', text: '该类型暂无协议（到「协议解析规则」另存为自定义协议）' }));
      sel.value = '';
      return;
    }
    list.forEach(function (p) {
      sel.appendChild(el('option', {
        value: p.id,
        text: p.name + (p.builtin ? '' : '（自定义）'),
        title: p.name + (p.builtin ? '' : '（自定义）')
      }));
    });
    sel.value = state.protocolId;
    sel.onchange = function () {
      state.protocolId = sel.value; updateVideoProtocolFields(); regenerateBody();
    };
  }

  // ---------- 类型 ----------
  function renderTypeTabs() {
    var box = $('type-tabs');
    clear(box);
    TYPES.forEach(function (t) {
      box.appendChild(el('button', {
        class: 'btn sm' + (t.id === state.type ? ' on' : ''),
        onclick: function () {
          state.type = t.id;
          if (state.model) {
            state.model.type = t.id;
            persistModels().then(renderModels);
          }
          renderTypeTabs(); renderForm(); renderProtocols();
          $('video-card').style.display = t.id === 'video' ? '' : 'none';
          updateTypeVisibility();
        }
      }, t.label));
    });
  }

  // ---------- 表单 & 请求体 ----------
  var FORM_DEFS = {
    text: [
      { key: 'system', label: 'System 提示词（可选）', type: 'textarea', rows: 2, value: '' },
      { key: 'prompt', label: 'Prompt', type: 'textarea', rows: 4, value: '用一句话解释什么是 Tauri' },
      { key: 'temperature', label: 'Temperature', type: 'text', value: '0.3' },
      { key: 'max_tokens', label: 'Max tokens', type: 'text', value: '1024' },
      {
        key: 'cache_ttl', label: 'TTL 缓存写入', type: 'select', value: '',
        options: [
          { value: '', label: '默认（不传，按服务端默认 5m 自动写入）' },
          { value: '5m', label: '5m' },
          { value: '1h', label: '1h' },
          { value: '__other__', label: '其他（自由填入）' }
        ]
      },
      { key: 'cache_ttl_other', label: '自定义 TTL（上方选「其他」时生效）', type: 'text', value: '' },
      {
        key: 'reasoning_effort', label: '思考强弱', type: 'select', value: '',
        options: [
          { value: '', label: '默认（不传）' },
          { value: 'low', label: 'low · 低' },
          { value: 'high', label: 'high · 高' },
          { value: 'max', label: 'max · 最强' }
        ]
      }
    ],
    image: [
      { key: 'prompt', label: 'Prompt', type: 'textarea', rows: 3, value: '一只戴宇航头盔的猫，赛博朋克风格' },
      { key: 'size', label: '尺寸', type: 'text', value: '1024x1024' },
      { key: 'n', label: '数量', type: 'text', value: '1' }
    ],
    video: [
      { key: 'prompt', label: 'Prompt', type: 'textarea', rows: 3, value: '镜头缓缓推近雨夜的城市天际线' },
      {
        key: 'kling_mode', label: 'Kling 接口形态', type: 'select', value: 'text-to-video/kling-3.0',
        options: [
          { value: 'text-to-video/kling-3.0', label: '文生视频 · kling-3.0（/text-to-video/kling-3.0）' }
        ]
      },
      { key: 'kling_audio', label: 'Kling 音频 settings.audio', type: 'select', value: '', options: [{ value: '', label: '默认（不传）' }] },
      { key: 'kling_multi_shot', label: 'Kling 多镜头 settings.multi_shot', type: 'select', value: '', options: [{ value: '', label: '默认（不传）' }] },
      { key: 'kling_character_orientation', label: 'Kling 动作控制人物朝向 settings.character_orientation', type: 'select', value: 'video', options: [{ value: 'video', label: 'video（跟随参考视频，视频最长 30s）' }, { value: 'image', label: 'image（跟随参考图，视频最长 10s）' }] },
      { key: 'kling_dynamic_range', label: 'Kling 动态范围 settings.dynamic_range', type: 'select', value: '', options: [{ value: '', label: '默认（不传）' }] },
      { key: 'kling_prompt_mode', label: 'Kling 4.5 提示词模式 settings.prompt_mode', type: 'select', value: '', options: [{ value: '', label: '默认（不传）' }] },
      {
        key: 'wan_audio', label: 'DashScope 音频 parameters.audio', type: 'select', value: 'true',
        options: [
          { value: 'true', label: 'true（开启音频，默认）' },
          { value: 'false', label: 'false（关闭音频）' },
          { value: '', label: '不传（按服务端默认）' }
        ]
      },
      {
        key: 'audio_setting', label: 'HappyHorse 编辑声音 audio_setting', type: 'select', value: '',
        options: [
          { value: '', label: '默认（不传，服务端 auto）' },
          { value: 'auto', label: 'auto（自动）' },
          { value: 'origin', label: 'origin（保留原声）' }
        ]
      },
      { key: 'reference_images', label: '参考素材 URL（每行一个，留空=不传 media）', type: 'textarea', rows: 4, value: '' },
      { key: 'resolution', label: '分辨率', type: 'text', value: '480P' },
      { key: 'ratio', label: '宽高比（16:9 / 9:16 / adaptive …）', type: 'text', value: '16:9' },
      { key: 'duration', label: '时长（秒，整数）', type: 'text', value: '3' },
      { key: 'interval', label: '基础轮询间隔（秒；每 10 轮递增一次，封顶 60 秒）', type: 'text', value: '10' },
      { key: 'max_rounds', label: '最大轮询次数', type: 'text', value: '120' }
    ],
    audio: [
      { key: 'text', label: '文本 / 转写内容', type: 'textarea', rows: 3, value: '你好，欢迎使用语音合成。' },
      { key: 'mode', label: '模式（tts / stt）', type: 'text', value: 'tts' },
      { key: 'voice', label: '音色', type: 'text', value: 'alloy' }
    ],
    embedding: [
      { key: 'input', label: '输入文本（多行=批量）', type: 'textarea', rows: 4, value: 'aigo 是开发者工具箱\nTauri 让应用体积更小' },
      { key: 'compare', label: '对比文本（可选，算余弦相似度）', type: 'text', value: '' }
    ]
  };

  var formValues = {};

  function renderForm() {
    var box = $('form-fields');
    clear(box);
    formValues = {};
    var defs = FORM_DEFS[state.type] || [];
    defs.forEach(function (d) {
      var field = el('div', { 'data-field': d.key });
      field.appendChild(el('label', { class: 'lbl', text: d.label }));
      var input;
      if (d.type === 'textarea') {
        input = el('textarea', { rows: d.rows || 3, 'data-key': d.key });
      } else if (d.type === 'select') {
        input = el('select', { 'data-key': d.key });
        (d.options || []).forEach(function (op) {
          input.appendChild(el('option', { value: op.value, text: op.label }));
        });
        input.addEventListener('change', function () {
          formValues[d.key] = input.value;
          if (d.key === 'kling_mode') {
            var rp = $('req-path');
            if (rp) { rp.value = '/' + input.value; state._klingAutoPath = true; }
            updateVideoProtocolFields();
          }
          if (d.key === 'cache_ttl') syncCacheTtlOther();
          regenerateBody();
        });
      } else {
        input = el('input', { type: 'text', 'data-key': d.key });
      }
      input.value = d.value;
      if (d.type !== 'select') {
        input.addEventListener('input', function () { formValues[d.key] = input.value; regenerateBody(); });
      }
      formValues[d.key] = d.value;
      field.appendChild(input);
      if (d.key === 'reference_images') {
        input.placeholder = BASE_MEDIA_PLACEHOLDER;
      }
      box.appendChild(field);
    });
    updateVideoProtocolFields();
    syncCacheTtlOther();
    regenerateBody();
  }

  // 「其他（自由填入）」才显示自定义 TTL 输入框；其余档位隐藏且不生效
  function syncCacheTtlOther() {
    var box = $('form-fields');
    if (!box) return;
    var field = box.querySelector('[data-field="cache_ttl_other"]');
    if (field) field.style.display = formValues.cache_ttl === '__other__' ? '' : 'none';
  }

  function resolvedCacheTtl() {
    var sel = formValues.cache_ttl || '';
    if (sel === '__other__') return String(formValues.cache_ttl_other || '').trim();
    return sel;
  }

  var BASE_MEDIA_PLACEHOLDER = '每行一个 URL；留空 = 不传 media\n不写 ---：全部是参考图（reference_image）\n写一条 ---：前段=首帧，后段=参考图（例：url1 / --- / url2；url1 / --- 仅首帧；--- / url2 仅尾帧）\n写两条 ---：三段依次是 首帧 / 参考图 / 尾帧（首尾帧仅适用于图片）\n视频/音频素材可写「类型 URL」（如 reference_video https://x.com/a.mp4），或按 .mp4/.mp3 等扩展名自动识别';

  // 各视频协议自带的参数约束（写入 placeholder / title）
  var VIDEO_PROTOCOL_HINTS = {
    minimax_h3_video: {
      prompt: 'MiniMax-H3：content 至少 1 个非空 text；首尾帧与参考素材互斥',
      resolution: '必填，仅 768P / 2K',
      ratio: '可选：adaptive / 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16',
      duration: '必填，4–15 秒整数（不支持 -1）',
      media: 'MiniMax-H3：图片 role=first_frame / last_frame / reference_image；视频 reference_video；音频 reference_audio；首尾帧与参考素材互斥'
    },
    wan_video: {
      prompt: 'model：wan3.0-video / wan3.0-video-prime / happywan / happywan-prime；prompt 与 media 至少一个；wan3.0 ≤ 20000 字符，happywan ≤ 25000 字符；DashScope 官方与 TopenRouter 都选本协议（Base 填各自根地址）；小马算力挂载用请求路径覆盖 /videos/dashscope/api/v1/services/aigc/video-generation/video-synthesis 与轮询覆盖 /videos/dashscope/api/v1/tasks/{task_id}',
      resolution: '480P / 720P / 1080P（缺省 1080P）',
      ratio: 'adaptive / 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16',
      duration: 'wan3.0：2–30 秒整数或 -1；happywan：2–45 秒整数（缺省 -1）；有视频输入时输入总时长 + 输出 ≤ 30/45 秒；happywan 编辑任务 duration 必须 -1、ratio 必须 adaptive',
      media: 'media.type：first_frame / last_frame / reference_image / reference_video / reference_audio / file / link；首尾帧与参考素材互斥；file 与 link 互斥（仅 wan3.0）；happywan 参考图 ≤ 50 张'
    },
    tokenpony_video: {
      prompt: '按模型限制：happyhorse-1.0-* ≤ 2500 字符；wan3.0-video ≤ 20000 字符',
      resolution: 'happyhorse：720P / 1080P；seedance / wan3.0：480P / 720P / 1080P；MiniMax-H3：768P / 2K',
      ratio: '按模型枚举：常见 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / adaptive 等',
      duration: 'happyhorse 3–15 秒；seedance 4–15 / 4–30 秒（按模型）；wan3.0 2–30 秒或 -1',
      media: 'happyhorse：r2v 用 reference_image（1–9 张）；i2v 用 first_frame；video-edit 必须带 reference_video（可加 reference_image）；首尾帧与参考素材互斥'
    },
    kling3_video: {
      prompt: 'Kling 3.0/4.0/4.5 官方新接口：文生视频用顶层 prompt + settings；图生/Omni/动作控制用 contents（prompt + 素材）',
      resolution: '按模型与形态限制：3.0-Turbo 720p/1080p；3.0 720p/1080p/4k；4.0 720p/1080p/4k；4.0-Flash 仅 720p；4.5-Preview 480p/1080p；动作控制 720p/1080p',
      ratio: '写入 settings.aspect_ratio（仅文生/Omni）：3.0 为 16:9/9:16/1:1；4.0 系为 21:9/16:9/9:16/1:1/4:3/3:4（Omni 另支持 adaptive）；4.5 另支持 adaptive',
      duration: '3.0 系 3–15 秒；4.0 3–30 秒；4.0-Flash 3–20 秒；4.5-Preview 3–45 秒；动作控制无 duration',
      media: '图生视频：3.0 支持 first_frame / last_frame / element；3.0-Turbo、4.0-Flash 仅 first_frame；4.0 支持 first_frame / middle_frame / last_frame；4.5 支持 first_frame + last_frame（最多 2 张）。Omni：3.0 支持 first_frame / last_frame / refer_image / feature_video / base_video / element；4.0 另支持 middle_frame；4.0-Flash 仅 first_frame / refer_image / feature_video / base_video / element。动作控制：image（参考图）+ video（动作视频）。可用「类型 URL」显式指定类型，如 middle_frame https://...'
    },
    sand_video: {
      prompt: 'Sand AI 原生协议：Base URL 填 https://api.sandai.cn，model 填已开通模型（如 magi-2）。parts 恰好 1 个 text（≤15000 字符），其余为素材，共 1–21 项；首尾帧请用「火山方舟 (Ark)」协议',
      resolution: '仅支持 1080p（脚本自动写入）',
      ratio: 'aspectRatio：宽:高（如 16:9 / 9:16 / 1:1）或 adaptive',
      duration: '正整数秒（如 5）或 -1（模型自选）；magi-2 为 4–30 秒',
      media: '每行一个素材：公网 HTTPS 直链或纯数字 assetId（POST /v1/assets 上传得到）。图片→reference_image（≤10），.mp4/.mov→reference_video（≤5，单段 2–30s、累计≤30s），.mp3/.wav→reference_audio（≤5，总时长≤30s）。原生接口不接收 role，首尾帧请改用方舟协议'
    },
    ark_video: {
      prompt: '火山方舟 contents/generations/tasks 兼容协议：model 填模型 ID（如 magi-2）。Base URL 填到 .../api/v3：方舟官方 https://ark.cn-beijing.volces.com/api/v3，tokenpony 挂载 https://api.tokenpony.cn/v1/videos/magi/api/v3。content 共 1–21 项',
      resolution: 'magi-2 只支持 1080p（默认）；其他方舟模型按表单值透传',
      ratio: '21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16 / adaptive',
      duration: 'magi-2：4–30 秒整数（示例 4/5）',
      media: '火山方舟 content 素材：图片 type=image_url + role=first_frame/last_frame/reference_image；.mp4 等→video_url；.mp3 等→audio_url。--- 分段约定同其他协议；素材必须是公网 HTTPS 直链（不支持 asset://）。magi-2 首尾帧与参考素材按方舟规则，别同时传冲突 role'
    }
  };

  // 按当前视频协议更新各字段的提示、placeholder 与默认值
  // Kling 各模型的官方新接口差异（3.0/3.0-Turbo/3.0-Omni/4.0/4.0-Flash/4.5-Preview）
  // 统一：POST /{text-to-video|image-to-video|omni-video|motion-control}/<pathModel>；轮询 GET /tasks?task_ids=
  function klingModelInfo() {
    var raw = String((state.model && state.model.id) || '').trim();
    var low = raw.toLowerCase();
    var pathModel = 'kling-3.0';
    if (/kling[\s_-]*4[._]5/.test(low)) pathModel = 'kling-4.5-preview';
    else if (/kling[\s_-]*4[._]0[\s_-]*flash/.test(low)) pathModel = 'kling-4.0-flash';
    else if (/kling[\s_-]*4[._]0/.test(low)) pathModel = 'kling-4.0';
    else if (/kling[\s_-]*3[._]0[\s_-]*turbo/.test(low)) pathModel = 'kling-3.0-turbo';
    else if (/kling[\s_-]*3[._]0[\s_-]*omni/.test(low)) pathModel = 'kling-3.0-omni';
    else if (/kling[\s_-]*3[._]0/.test(low)) pathModel = 'kling-3.0';

    var base = {
      pathModel: pathModel,
      modes: ['text-to-video', 'image-to-video'],
      res: ['720p', '1080p'],
      defaultRes: '720p',
      duration: [3, 15],
      ratios: ['16:9', '9:16', '1:1'],
      omniRatios: null,
      audioText: [],
      audioImage: [],
      audioOmni: [],
      audioMotion: [],
      multiShot: false,
      dynamicRange: false,
      promptMode: false,
      imageTypes: ['first_frame'],
      omniTypes: []
    };
    if (pathModel === 'kling-3.0-turbo') {
      return base;
    }
    if (pathModel === 'kling-3.0') {
      base.modes = ['text-to-video', 'image-to-video', 'omni-video', 'motion-control'];
      base.res = ['720p', '1080p', '4k'];
      base.audioText = base.audioImage = ['native', 'off'];
      base.audioOmni = ['native', 'original', 'off'];
      base.audioMotion = ['original', 'off'];
      base.multiShot = true;
      base.imageTypes = ['first_frame', 'last_frame', 'element'];
      base.omniTypes = ['first_frame', 'last_frame', 'refer_image', 'feature_video', 'base_video', 'element'];
      return base;
    }
    if (pathModel === 'kling-3.0-omni') {
      base.modes = ['omni-video'];
      base.res = ['720p', '1080p', '4k'];
      base.audioOmni = ['native', 'original', 'off'];
      base.multiShot = true;
      base.omniTypes = ['first_frame', 'last_frame', 'refer_image', 'feature_video', 'base_video', 'element'];
      return base;
    }
    if (pathModel === 'kling-4.0') {
      base.modes = ['text-to-video', 'image-to-video', 'omni-video'];
      base.res = ['720p', '1080p', '4k'];
      base.defaultRes = '1080p';
      base.duration = [3, 30];
      base.ratios = ['21:9', '16:9', '9:16', '1:1', '4:3', '3:4'];
      base.omniRatios = ['21:9', '16:9', '9:16', '1:1', '4:3', '3:4', 'adaptive'];
      base.audioOmni = ['native', 'original'];
      base.dynamicRange = true;
      base.imageTypes = ['first_frame', 'middle_frame', 'last_frame'];
      base.omniTypes = ['first_frame', 'middle_frame', 'last_frame', 'refer_image', 'feature_video', 'base_video', 'element'];
      return base;
    }
    if (pathModel === 'kling-4.0-flash') {
      base.modes = ['text-to-video', 'image-to-video', 'omni-video'];
      base.res = ['720p'];
      base.defaultRes = '720p';
      base.duration = [3, 20];
      base.ratios = ['21:9', '16:9', '9:16', '1:1', '4:3', '3:4'];
      base.omniRatios = ['21:9', '16:9', '9:16', '1:1', '4:3', '3:4', 'adaptive'];
      base.audioOmni = ['native', 'original'];
      base.imageTypes = ['first_frame'];
      base.omniTypes = ['first_frame', 'refer_image', 'feature_video', 'base_video', 'element'];
      return base;
    }
    if (pathModel === 'kling-4.5-preview') {
      base.modes = ['text-to-video', 'image-to-video'];
      base.res = ['480p', '1080p'];
      base.defaultRes = '1080p';
      base.duration = [3, 45];
      base.ratios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'];
      base.promptMode = true;
      base.imageTypes = ['first_frame', 'last_frame'];
      return base;
    }
    return base;
  }

  function updateVideoProtocolFields() {
    if (state.type !== 'video') return;
    var box = $('form-fields');
    var hints = VIDEO_PROTOCOL_HINTS[state.protocolId] || {};
    var isHappyEdit = state.protocolId === 'wan_video' && /happyhorse.*video-edit/i.test(state.model ? state.model.id : '');
    if (isHappyEdit) {
      hints = Object.assign({}, hints, {
        prompt: 'HappyHorse 视频编辑：编辑指令 ≤ 2500 字符；输出时长跟随输入视频（3–15 秒，>15 秒截取前 15 秒）',
        resolution: '编辑仅 720P / 1080P（默认 1080P；1.0 全系无 480P）',
        media: '有且仅有 1 个视频（写 video URL 或按 .mp4 自动识别，type=video）；可另加 0–5 个 reference_image'
      });
    }
    var resField = box.querySelector('[data-field="resolution"]');
    var durField = box.querySelector('[data-field="duration"]');
    var ratioField = box.querySelector('[data-field="ratio"]');
    var promptField = box.querySelector('[data-field="prompt"]');
    var mediaField = box.querySelector('[data-field="reference_images"]');
    function setHint(field, key, labelText, defaultPlaceholder) {
      if (!field) return;
      var input = field.querySelector('input, textarea, select');
      var label = field.querySelector('label');
      if (input) {
        var ph = hints[key] || defaultPlaceholder || '';
        input.placeholder = ph;
        if (hints[key]) input.title = hints[key];
      }
      if (label && labelText) label.textContent = labelText;
    }
    var isMini = state.protocolId === 'minimax_h3_video';
    var isKling = state.protocolId === 'kling3_video';
    var audioSettingField = box.querySelector('[data-field="audio_setting"]');
    if (audioSettingField) audioSettingField.style.display = isHappyEdit ? '' : 'none';
    var wanAudioField = box.querySelector('[data-field="wan_audio"]');
    if (wanAudioField) {
      wanAudioField.style.display = (state.protocolId === 'wan_video' && !isHappyEdit) ? '' : 'none';
      var waSel = wanAudioField.querySelector('select');
      if (waSel) waSel.title = 'DashScope 通用文生/图生视频契约：parameters.audio（true/false，默认 true）；HappyHorse 编辑无此字段，改用 audio_setting';
    }
    var klingField = box.querySelector('[data-field="kling_mode"]');
    var reqPath = $('req-path');
    var km = isKling ? klingModelInfo() : null;
    var kAction = '';
    if (isKling) {
      var kOpts = km.modes.map(function (action) {
        var label = action === 'text-to-video' ? '文生视频'
          : action === 'image-to-video' ? '图生视频'
            : action === 'omni-video' ? 'Omni 视频' : '动作控制';
        // 3.0 的 Omni 能力走 /omni-video/kling-3.0-omni；文生/图生/动作控制走 kling-3.0
        var pathModel = (action === 'omni-video' && km.pathModel === 'kling-3.0') ? 'kling-3.0-omni' : km.pathModel;
        return { value: action + '/' + pathModel, label: label + ' · ' + pathModel + '（/' + action + '/' + pathModel + '）' };
      });
      if (klingField) {
        klingField.style.display = '';
        var kSel = klingField.querySelector('select');
        if (kSel) {
          var curAction = String(formValues.kling_mode || '').split('/')[0];
          var picked = kOpts.find(function (o) { return o.value.split('/')[0] === curAction; }) || kOpts[0];
          clear(kSel);
          kOpts.forEach(function (o) { kSel.appendChild(el('option', { value: o.value, text: o.label })); });
          kSel.value = picked.value;
          formValues.kling_mode = picked.value;
        }
      }
      kAction = String(formValues.kling_mode || kOpts[0].value).split('/')[0];
      if (reqPath && (!reqPath.value.trim() || state._klingAutoPath)) {
        reqPath.value = '/' + formValues.kling_mode;
        state._klingAutoPath = true;
      }
    } else {
      if (klingField) klingField.style.display = 'none';
      if (state._klingAutoPath && reqPath && /^\/(text-to-video|image-to-video|omni-video|motion-control)\/kling-/.test(reqPath.value.trim())) {
        reqPath.value = '';
        state._klingAutoPath = false;
      }
    }
    // Kling 专属参数行：按模型 / 接口形态显示并重建可选项
    var KLING_AUDIO_LABELS = { native: 'native（原生音频）', original: 'original（保留参考视频原声）', off: 'off（关闭音频）' };
    function klingFieldSelect(key, visible, values, labels) {
      var f = box.querySelector('[data-field="' + key + '"]');
      if (!f) return;
      f.style.display = visible ? '' : 'none';
      if (!visible) { formValues[key] = ''; return; }
      var sel = f.querySelector('select');
      if (!sel) return;
      var cur = formValues[key];
      var opts = [{ value: '', label: '默认（不传）' }].concat((values || []).map(function (val) {
        return { value: val, label: (labels && labels[val]) || val };
      }));
      clear(sel);
      opts.forEach(function (o) { sel.appendChild(el('option', { value: o.value, text: o.label })); });
      sel.value = opts.some(function (o) { return o.value === cur; }) ? cur : '';
      formValues[key] = sel.value;
    }
    if (isKling) {
      var audioVals = kAction === 'text-to-video' ? km.audioText
        : kAction === 'image-to-video' ? km.audioImage
          : kAction === 'omni-video' ? km.audioOmni : km.audioMotion;
      klingFieldSelect('kling_audio', audioVals.length > 0, audioVals, KLING_AUDIO_LABELS);
      klingFieldSelect('kling_multi_shot', km.multiShot && kAction !== 'motion-control', ['true', 'false'], { 'true': 'true（生成多镜头）', 'false': 'false（关闭多镜头）' });
      klingFieldSelect('kling_dynamic_range', km.dynamicRange, ['sdr', 'hdr'], { sdr: 'sdr', hdr: 'hdr（仅 1080p/4k）' });
      klingFieldSelect('kling_prompt_mode', km.promptMode && (kAction === 'text-to-video' || kAction === 'image-to-video'), ['director', 'precision'], { director: 'director', precision: 'precision（白名单企业）' });
      var orientField = box.querySelector('[data-field="kling_character_orientation"]');
      if (orientField) {
        orientField.style.display = kAction === 'motion-control' ? '' : 'none';
        if (kAction === 'motion-control') {
          var oSel = orientField.querySelector('select');
          if (oSel) { formValues.kling_character_orientation = oSel.value || 'video'; }
        }
      }
    } else {
      ['kling_audio', 'kling_multi_shot', 'kling_character_orientation', 'kling_dynamic_range', 'kling_prompt_mode'].forEach(function (key) {
        var f = box.querySelector('[data-field="' + key + '"]');
        if (f) f.style.display = 'none';
      });
    }
    var isSand = state.protocolId === 'sand_video';
    var isArk = state.protocolId === 'ark_video';
    var klingModeLabel = isKling ? (kAction === 'text-to-video' ? '文生视频' : kAction === 'image-to-video' ? '图生视频' : kAction === 'omni-video' ? 'Omni 视频' : '动作控制') : '';
    var resLabelText = isHappyEdit ? '分辨率（HappyHorse 编辑：仅 720P / 1080P）'
      : isMini ? '分辨率（MiniMax：768P / 2K）'
        : (isKling ? ('分辨率（Kling ' + km.pathModel + ' · ' + klingModeLabel + '：' + (kAction === 'motion-control' ? ['720p', '1080p'] : km.res).join(' / ') + '）')
          : ((isSand || isArk) ? '分辨率（固定 1080p，脚本自动写入）'
            : (state.protocolId === 'tokenpony_video' ? '分辨率（按模型：720P/1080P 或 480P/720P/1080P）' : '分辨率（480P / 720P / 1080P）')));
    var durLabelText = isMini ? '时长（秒，MiniMax：4–15 整数）' : (isKling ? ('时长（秒，Kling ' + km.pathModel + '：' + km.duration[0] + '–' + km.duration[1] + ' 整数' + (kAction === 'motion-control' ? '；动作控制不传 duration' : '') + '）') : ((isSand || isArk) ? '时长（秒，4–30 整数）' : '时长（秒，整数）'));
    var ratioLabelText = isKling ? ('宽高比（Kling ' + (kAction === 'omni-video' && km.omniRatios ? km.omniRatios : km.ratios).join(' / ') + (kAction === 'image-to-video' || kAction === 'motion-control' ? '；当前形态不写入' : '') + '）')
      : (isSand ? '宽高比（Sand AI：写入 aspectRatio）' : (isArk ? '宽高比（方舟：写入 ratio）' : '宽高比'));
    if (isHappyEdit) {
      if (durField) durField.style.display = 'none';
      if (ratioField) ratioField.style.display = 'none';
    } else if (isKling) {
      if (durField) durField.style.display = kAction === 'motion-control' ? 'none' : '';
      if (ratioField) ratioField.style.display = (kAction === 'image-to-video' || kAction === 'motion-control') ? 'none' : '';
    } else {
      if (durField) durField.style.display = '';
      if (ratioField) ratioField.style.display = '';
    }
    setHint(resField, 'resolution', resLabelText, '480P / 720P / 1080P');
    setHint(durField, 'duration', durLabelText, '如 5；部分模型支持 -1（智能时长）');
    setHint(ratioField, 'ratio', ratioLabelText, '如 16:9 / 9:16 / adaptive');
    setHint(promptField, 'prompt', 'Prompt', '视频内容描述 / 编辑指令');
    if (mediaField) {
      var mi = mediaField.querySelector('textarea');
      if (mi) {
        mi.placeholder = BASE_MEDIA_PLACEHOLDER + (hints.media ? '\n' + hints.media : '');
        if (hints.media) mi.title = hints.media;
      }
    }
    if (!resField) return;
    var resInput = resField.querySelector('input');
    if (!resInput) return;
    if (isHappyEdit) {
      if (!/^(720P|1080P)$/i.test(resInput.value.trim())) {
        resInput.value = '1080P';
        formValues.resolution = '1080P';
      }
    } else if (isMini) {
      if (['768P', '2K'].indexOf(resInput.value.trim()) === -1) {
        resInput.value = '768P';
        formValues.resolution = '768P';
      }
      if (durField) {
        var durInput = durField.querySelector('input');
        var n = parseInt(formValues.duration, 10);
        if (durInput && (isNaN(n) || n < 4 || n > 15)) {
          durInput.value = '6';
          formValues.duration = '6';
        }
      }
    } else if (isKling) {
      var low = resInput.value.trim().toLowerCase();
      var klingRes = kAction === 'motion-control' ? ['720p', '1080p'] : km.res;
      if (klingRes.indexOf(low) === -1) low = km.defaultRes;
      else if (low === '480p' && km.defaultRes === '1080p') low = '1080p'; // 4.5 的 480p 是草稿模式，默认用 1080p
      resInput.value = low;
      formValues.resolution = low;
      if (kAction !== 'motion-control' && durField) {
        var kdurInput = durField.querySelector('input');
        var kn = parseInt(formValues.duration, 10);
        if (kdurInput && (isNaN(kn) || kn < km.duration[0] || kn > km.duration[1])) {
          var kd = Math.max(km.duration[0], Math.min(km.duration[1], 5));
          kdurInput.value = String(kd);
          formValues.duration = String(kd);
        }
      }
      if ((kAction === 'text-to-video' || kAction === 'omni-video') && ratioField) {
        var kRatioInput = ratioField.querySelector('input');
        var rVals = kAction === 'omni-video' && km.omniRatios ? km.omniRatios : km.ratios;
        if (kRatioInput && rVals.indexOf(String(formValues.ratio || '').trim()) === -1) {
          kRatioInput.value = rVals[0];
          formValues.ratio = rVals[0];
        }
      }
    } else if (isSand || isArk) {
      // Sand AI / 方舟要求时长 4–30；分辨率默认 1080p
      if (durField) {
        var mdi = durField.querySelector('input');
        var mn = parseInt(formValues.duration, 10);
        if (mdi && (isNaN(mn) || mn < 4 || mn > 30)) {
          mdi.value = '5';
          formValues.duration = '5';
        }
      }
      if (resInput.value.trim().toLowerCase() === '480p' || !resInput.value.trim()) {
        resInput.value = '1080p';
        formValues.resolution = '1080p';
      }
    } else {
      var curRes = resInput.value.trim();
      if (['768P', '2K'].indexOf(curRes) !== -1) {
        resInput.value = '720P';
        formValues.resolution = '720P';
      } else if (['720p', '1080p', '4k'].indexOf(curRes) !== -1) {
        resInput.value = curRes === '720p' ? '720P' : '1080P';
        formValues.resolution = resInput.value;
      }
    }
  }

  // 协议对应的首帧/尾帧 type 名称（参考图统一为 reference_image）
  function mediaTypeNames(protoId) {
    if (protoId === 'tokenpony_video') {
      // 小马算力实际网关校验要求 first_frame / last_frame（文档写 first_image/last_image，以接口为准）
      return { first: 'first_frame', last: 'last_frame', ref: 'reference_image' };
    }
    return { first: 'first_frame', last: 'last_frame', ref: 'reference_image' };
  }

  /**
   * 解析参考素材输入（分隔线为单独一行的 3 个及以上短横线）：
   * - 0 条分隔线：全部是参考图 reference_image
   * - 1 条分隔线：前段=首帧、后段=参考图
   *     url1 / --- / url2  => 首帧 url1 + 参考图 url2
   *     url1 / ---         => 仅首帧
   *     --- / url2         => 仅尾帧（前段为空时后段按尾帧处理）
   * - 2 条及以上分隔线：第一段=首帧、中间段=参考图、最后一段=尾帧
   *     url1 / --- / --- / url2 => 首帧 + 尾帧
   *     url1 / --- / url2 / --- / url3 => 首帧 + 参考图 + 尾帧
   */
  function parseMediaEntries(protoId) {
    var names = mediaTypeNames(protoId);
    var lines = String(formValues.reference_images || '').split(/\r?\n/).map(function (s) { return s.trim(); });
    var sections = [[]];
    lines.forEach(function (line) {
      if (/^-{3,}$/.test(line)) {
        sections.push([]);
      } else if (line) {
        sections[sections.length - 1].push(line);
      }
    });
    var out = [];
    var EXPLICIT_TYPES = ['reference_image', 'reference_video', 'reference_audio', 'first_frame', 'middle_frame', 'last_frame', 'first_image', 'last_image', 'file', 'link', 'refer_image', 'feature_video', 'base_video', 'image', 'video', 'element', 'voice'];
    function push(list, defaultType) {
      list.forEach(function (raw) {
        var type = defaultType;
        var url = raw;
        // 支持 "类型 URL" 前缀显式指定类型，如：reference_video https://x/demo.mp4
        var m = raw.match(/^([a-z_]+)\s+(\S+)$/i);
        if (m && EXPLICIT_TYPES.indexOf(m[1].toLowerCase()) !== -1) {
          type = m[1].toLowerCase();
          url = m[2];
        } else {
          // 视频/音频素材没有首尾帧概念：按扩展名自动改用 reference_video / reference_audio
          var cleanUrl = url.split(/[?#]/)[0].toLowerCase();
          if (/\.(mp4|mov|webm|mkv|avi|m4v)$/.test(cleanUrl)) {
            type = 'reference_video';
          } else if (/\.(mp3|wav|m4a|aac|ogg|flac)$/.test(cleanUrl)) {
            type = 'reference_audio';
          }
        }
        out.push({ type: type, url: url });
      });
    }
    var sepCount = sections.length - 1;
    if (sepCount === 0) {
      push(sections[0], names.ref);
      return out;
    }
    if (sepCount === 1) {
      if (!sections[0].length) {
        push(sections[1], names.last);
      } else {
        push(sections[0], names.first);
        push(sections[1], names.ref);
      }
      return out;
    }
    push(sections[0], names.first);
    for (var i = 1; i < sections.length - 1; i++) push(sections[i], names.ref);
    push(sections[sections.length - 1], names.last);
    return out;
  }

  function buildBodyForType() {
    var v = formValues;
    var protoId = state.protocolId;
    var modelId = state.model ? state.model.id : '';
    var obj;
    if (state.type === 'text') {
      var ttl = resolvedCacheTtl();
      var effort = String(v.reasoning_effort || '').trim();
      if (protoId === 'messages') {
        obj = { model: modelId, system: v.system || '', messages: [{ role: 'user', content: v.prompt || '' }], max_tokens: parseInt(v.max_tokens, 10) || 1024 };
        delete obj.stream;
        if (ttl) obj.cache_control = { type: 'ephemeral', ttl: ttl };
        if (effort) obj.output_config = { effort: effort };
        if ($('chk-stream').checked) obj.stream = true;
      } else if (protoId === 'responses') {
        obj = { model: modelId, instructions: v.system || '', input: v.prompt || '' };
        if (ttl) obj.prompt_cache_options = { mode: 'implicit', ttl: ttl };
        if (effort) obj.reasoning = { effort: effort };
        if ($('chk-stream').checked) obj.stream = true;
      } else if (protoId === 'generate_content') {
        var parts = [];
        if (v.system) parts.push({ text: v.system });
        parts.push({ text: v.prompt || '' });
        obj = { contents: [{ role: 'user', parts: parts }] };
      } else {
        obj = {
          model: modelId,
          messages: [
            v.system ? { role: 'system', content: v.system } : null,
            { role: 'user', content: v.prompt || '' }
          ].filter(Boolean),
          temperature: parseFloat(v.temperature) || 0,
          max_tokens: parseInt(v.max_tokens, 10) || 1024,
          stream: $('chk-stream').checked
        };
        if (ttl) obj.prompt_cache_options = { mode: 'implicit', ttl: ttl };
        if (effort) obj.reasoning_effort = effort;
        if (!$('chk-stream').checked) delete obj.stream;
      }
    } else if (state.type === 'image') {
      obj = { model: modelId, prompt: v.prompt || '', n: parseInt(v.n, 10) || 1, size: v.size || '1024x1024' };
    } else if (state.type === 'video') {
      var dur = parseInt(v.duration, 10);
      if (isNaN(dur)) dur = 5;
      var media = parseMediaEntries(protoId);
      if (protoId === 'wan_video') {
        var isHappyEdit = /happyhorse.*video-edit/i.test(modelId);
        var params;
        if (isHappyEdit) {
          // HappyHorse 视频编辑官方契约：只支持 resolution(720P/1080P，默认1080P) 与 audio_setting(auto/origin)；
          // 不支持 ratio / duration / audio，输出时长跟随输入视频。
          params = { resolution: /^(720P|1080P)$/i.test(String(v.resolution || '').trim()) ? String(v.resolution).trim().toUpperCase() : '1080P' };
          if (v.audio_setting) params.audio_setting = v.audio_setting;
        } else {
          params = {
            resolution: v.resolution || '720P',
            ratio: v.ratio || 'adaptive',
            duration: dur
          };
          if (v.wan_audio === 'true') params.audio = true;
          else if (v.wan_audio === 'false') params.audio = false;
        }
        obj = { model: modelId, input: { prompt: v.prompt || '' }, parameters: params };
        if (media.length) {
          obj.input.media = isHappyEdit ? media.map(function (m) {
            if (m.type === 'reference_video' || m.type === 'video' || m.type === 'feature_video' || m.type === 'base_video') {
              return { type: 'video', url: m.url };
            }
            return { type: 'reference_image', url: m.url };
          }) : media;
        }
      } else if (protoId === 'minimax_h3_video') {
        // MiniMax 官方 /v2 契约：content 数组，文本 + 带 role 的媒体项
        var mmContent = [{ type: 'text', text: v.prompt || '' }];
        media.forEach(function (m) {
          if (m.type === 'reference_video') {
            mmContent.push({ type: 'video_url', role: 'reference_video', video_url: { url: m.url } });
          } else if (m.type === 'reference_audio') {
            mmContent.push({ type: 'audio_url', role: 'reference_audio', audio_url: { url: m.url } });
          } else if (m.type === 'reference_image' || m.type === 'first_frame' || m.type === 'last_frame' || m.type === 'first_image' || m.type === 'last_image') {
            var role = m.type === 'first_image' ? 'first_frame' : (m.type === 'last_image' ? 'last_frame' : m.type);
            mmContent.push({ type: 'image_url', role: role, image_url: { url: m.url } });
          }
        });
        // 按用户输入原样透传（不做静默修正）；仅在为空/非法时用协议默认值
        var mmDur = isNaN(dur) ? 6 : dur;
        var mmRes = String(v.resolution || '').trim() || '768P';
        obj = { model: modelId, duration: mmDur, resolution: mmRes, content: mmContent };
        if (v.ratio) obj.ratio = v.ratio;
      } else if (protoId === 'kling3_video') {
        // Kling 官方新接口（3.0 / 3.0-Turbo / 3.0-Omni / 4.0 / 4.0-Flash / 4.5-Preview）：
        // 文生视频用顶层 prompt + settings；图生 / Omni / 动作控制用 contents 数组（prompt + 素材）
        var km = klingModelInfo();
        var kmode = v.kling_mode || ('text-to-video/' + km.pathModel);
        var kaction = String(kmode).split('/')[0];
        var kres = String(v.resolution || '').trim().toLowerCase() || km.defaultRes;
        var ks = { resolution: kres };
        if (kaction !== 'motion-control') ks.duration = dur;
        if (kaction === 'text-to-video' || kaction === 'omni-video') ks.aspect_ratio = v.ratio || (kaction === 'omni-video' && km.omniRatios ? 'adaptive' : '16:9');
        if (kaction === 'motion-control') ks.character_orientation = v.kling_character_orientation || 'video';
        if (v.kling_audio) ks.audio = v.kling_audio;
        if (v.kling_multi_shot === 'true' || v.kling_multi_shot === 'false') ks.multi_shot = v.kling_multi_shot === 'true';
        if (v.kling_dynamic_range) ks.dynamic_range = v.kling_dynamic_range;
        if (v.kling_prompt_mode) ks.prompt_mode = v.kling_prompt_mode;
        if (kaction === 'text-to-video') {
          obj = { prompt: v.prompt || '', settings: ks };
        } else {
          var kcontents = [{ type: 'prompt', text: v.prompt || '' }];
          var kmedia = [];
          if (kaction === 'image-to-video') {
            media.forEach(function (m) {
              var kt = null;
              if (m.type === 'element') kt = 'element';
              else if (m.type === 'first_frame' || m.type === 'first_image' || m.type === 'reference_image' || m.type === 'image') kt = 'first_frame';
              else if (m.type === 'last_frame' || m.type === 'last_image') kt = 'last_frame';
              else if (m.type === 'middle_frame') kt = 'middle_frame';
              if (!kt || km.imageTypes.indexOf(kt) === -1) return;
              if (kt === 'element') { kmedia.push({ type: 'element', element_id: m.url }); return; }
              // 同一类型只保留一条，避免多张普通参考图重复映射成多个 first_frame
              if (kmedia.some(function (x) { return x.type === kt; })) return;
              kmedia.push({ type: kt, url: m.url });
            });
            kmedia.sort(function (a, b) {
              var rank = { first_frame: 0, middle_frame: 1, last_frame: 2, element: 3 };
              return (rank[a.type] || 0) - (rank[b.type] || 0);
            });
          } else if (kaction === 'omni-video') {
            media.forEach(function (m) {
              var kt = null;
              if (m.type === 'first_frame' || m.type === 'first_image') kt = 'first_frame';
              else if (m.type === 'middle_frame') kt = 'middle_frame';
              else if (m.type === 'last_frame' || m.type === 'last_image') kt = 'last_frame';
              else if (m.type === 'refer_image' || m.type === 'reference_image' || m.type === 'image') kt = 'refer_image';
              else if (m.type === 'feature_video' || m.type === 'reference_video' || m.type === 'video') kt = 'feature_video';
              else if (m.type === 'base_video') kt = 'base_video';
              else if (m.type === 'element' || m.type === 'voice') kt = m.type;
              if (!kt || km.omniTypes.indexOf(kt) === -1) return;
              if (kt === 'element') { kmedia.push({ type: 'element', element_id: m.url }); return; }
              if (kt === 'voice') { kmedia.push({ type: 'voice', voice_id: m.url }); return; }
              kmedia.push({ type: kt, url: m.url });
            });
          } else if (kaction === 'motion-control') {
            var mImage = null, mVideo = null;
            media.forEach(function (m) {
              if (m.type === 'image' || m.type === 'reference_image' || m.type === 'first_frame' || m.type === 'first_image') { if (!mImage) mImage = m.url; }
              else if (m.type === 'video' || m.type === 'reference_video') { if (!mVideo) mVideo = m.url; }
              else if (m.type === 'element' && !kmedia.some(function (x) { return x.type === 'element'; })) kmedia.push({ type: 'element', element_id: m.url });
            });
            if (mImage) kmedia.unshift({ type: 'image', url: mImage });
            if (mVideo) kmedia.push({ type: 'video', url: mVideo });
          }
          obj = { contents: kcontents.concat(kmedia), settings: ks };
        }
      } else if (protoId === 'tokenpony_video') {
        obj = {
          model: modelId,
          prompt: v.prompt || '',
          resolution: v.resolution || '720P',
          ratio: v.ratio || '16:9',
          duration: dur
        };
        if (media.length) obj.media = media;
      } else if (protoId === 'sand_video') {
        // Sand AI 原生协议：parts 数组（text + reference_image/video/audio，素材用 assetId 或 url）
        var parts = [{ type: 'text', text: v.prompt || '' }];
        media.forEach(function (m) {
          var src = /^\d+$/.test(m.url) ? { assetId: m.url } : { url: m.url };
          if (m.type === 'reference_video') {
            parts.push({ type: 'reference_video', video: src });
          } else if (m.type === 'reference_audio') {
            parts.push({ type: 'reference_audio', audio: src });
          } else {
            // Sand AI 原生接口不接收 role，首尾帧请改用「火山方舟 (Ark)」协议
            parts.push({ type: 'reference_image', image: src });
          }
        });
        var sandDur = isNaN(dur) ? 5 : dur;
        obj = {
          model: modelId,
          parts: parts,
          duration: sandDur,
          aspectRatio: v.ratio || '16:9',
          resolution: '1080p',
          generateAudio: true
        };
      } else if (protoId === 'ark_video') {
        // 火山方舟 contents/generations/tasks：content 数组（text + image_url/video_url/audio_url，带 role）
        var arkContent = [{ type: 'text', text: v.prompt || '' }];
        media.forEach(function (m) {
          if (m.type === 'reference_video') {
            arkContent.push({ type: 'video_url', video_url: { url: m.url } });
          } else if (m.type === 'reference_audio') {
            arkContent.push({ type: 'audio_url', audio_url: { url: m.url } });
          } else {
            var role = m.type === 'first_image' ? 'first_frame' : (m.type === 'last_image' ? 'last_frame' : m.type);
            arkContent.push({ type: 'image_url', image_url: { url: m.url }, role: role });
          }
        });
        var arkDur = isNaN(dur) ? 5 : dur;
        obj = {
          model: modelId,
          content: arkContent,
          duration: arkDur,
          ratio: v.ratio || '16:9',
          generate_audio: true
        };
        // magi-2 只支持 1080p；其他方舟模型按表单分辨率透传
        obj.resolution = (v.resolution || '1080p').toLowerCase() === '1080p' ? '1080p' : (v.resolution || '1080p');
      } else {
        obj = { model: modelId, prompt: v.prompt || '', duration: v.duration || '5', resolution: v.resolution || '720P' };
      }
    } else if (state.type === 'audio') {
      obj = { model: modelId, input: v.text || '', voice: v.voice || 'alloy', response_format: 'mp3' };
    } else if (state.type === 'embedding') {
      var lines = (v.input || '').split('\n').filter(function (s) { return s.trim(); });
      obj = { model: modelId, input: lines.length === 1 ? lines[0] : lines };
    } else {
      obj = { model: modelId, prompt: '' };
    }
    return obj;
  }

  function regenerateBody() {
    $('req-body').value = JSON.stringify(buildBodyForType(), null, 2);
    updateRequestPreview();
  }

  var previewTimer = null;
  function updateRequestPreview() {
    var box = $('req-preview');
    if (!box) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(function () {
      var p = provider();
      if (!p) { box.textContent = '请先选择供应商'; return; }
      var body;
      try { body = currentBody(); } catch (e) { body = '{}'; }
      invoke('llm_test_preview_request', {
        args: {
          providerId: p.id,
          protocolId: state.protocolId,
          modelId: state.model ? state.model.id : '',
          kind: state.type,
          body: body,
          endpointPath: $('req-path') ? $('req-path').value.trim() : '',
          parseOverrides: null
        }
      }).then(function (r) {
        var lines = [r.method + ' ' + r.url];
        (r.headers || []).forEach(function (h) { lines.push(h[0] + ': ' + h[1]); });
        lines.push('单次请求超时：10 秒');
        box.textContent = lines.join('\n');
      }).catch(function (e) {
        box.textContent = '请求预览失败：' + (e.message || e);
      });
    }, 120);
  }

  // ---------- 发送 ----------
  function currentBody() {
    var raw = $('req-body').value.trim();
    if (!raw) return '{}';
    try { JSON.parse(raw); return raw; } catch (e) { throw new Error('原始请求体不是合法 JSON: ' + e.message); }
  }

  function buildArgs() {
    var body;
    try { body = currentBody(); } catch (e) { toast(e.message, 'err'); return null; }
    return {
      providerId: state.providerId,
      protocolId: state.protocolId,
      modelId: state.model ? state.model.id : '',
      kind: state.type,
      body: body,
      endpointPath: $('req-path').value.trim(),
      pollPath: $('req-poll-path') ? $('req-poll-path').value.trim() : '',
      parseOverrides: null
    };
  }

  function send() {
    if (!provider()) return toast('请先选择供应商', 'err');
    if (!activeModel()) return toast('请先选择模型', 'err');
    if (!protocol()) return toast('当前类型没有可用协议，请到「协议解析规则」中另存为自定义协议并选择对应分类', 'err');
    if (state.type === 'text' && $('chk-stream').checked) return sendStream();
    if (state.type === 'video') return sendVideo();
    return sendOnce();
  }

  function renderResult(r) {
    var area = $('result-area');
    clear(area);
    $('result-status').textContent = r.ok ? '完成' : '失败';
    $('result-status').style.color = r.ok ? 'var(--text-muted)' : 'var(--error-color, #ef4444)';
    var text = r.text || '';
    if (r.text) {
      if (state.type === 'embedding') {
        area.appendChild(el('div', { class: 'mono', style: { fontSize: '11.5px', lineHeight: '1.6', whiteSpace: 'pre-wrap' }, text: text }));
      } else {
        var pre = el('div', { style: { whiteSpace: 'pre-wrap', lineHeight: '1.7', fontSize: '13px' }, text: text });
        area.appendChild(pre);
      }
    }
    if (!r.ok && r.error) {
      area.appendChild(el('div', { style: { color: 'var(--error-color, #ef4444)', whiteSpace: 'pre-wrap', lineHeight: '1.6', fontSize: '12px' }, text: '失败: ' + r.error }));
    }
    if (r.ok && state.type === 'embedding' && !r.text) {
      var vecInfo = '';
      try {
        var data = r.parsed && r.parsed.data;
        if (Array.isArray(data) && data.length) {
          var dim = data[0] && data[0].embedding && data[0].embedding.length;
          vecInfo = '，共 ' + data.length + ' 条' + (dim ? '，维度 ' + dim : '');
        }
      } catch (e) {}
      area.appendChild(el('div', { class: 'hint', text: 'Embedding 请求成功' + vecInfo + '，向量文件见下方路径；原始返回可在「原始返回数据」中查看' }));
    }
    if (r.ok && state.type === 'video' && (!r.files || !r.files.length)) {
      area.appendChild(el('div', { class: 'hint', text: '任务完成' + (r.status ? '（' + r.status + '）' : '') + '，但未发现已落盘文件，请查看原始返回' }));
    }
    if (r.files && r.files.length) {
      r.files.forEach(function (f) {
        if (f.kind === 'images') {
          area.appendChild(el('img', { class: 'result-img', src: fileUrl(f.path) }));
        } else if (f.kind === 'videos' || f.path.toLowerCase().endsWith('.mp4') || f.path.toLowerCase().endsWith('.webm')) {
          var v = el('video', { controls: 'controls', preload: 'metadata', style: { maxWidth: '100%', maxHeight: '300px', marginTop: '6px', borderRadius: '8px' }, src: fileUrl(f.path) });
          v.addEventListener('error', function () {
            var tip = el('div', { class: 'hint', style: { marginTop: '4px', color: 'var(--error-color, #ef4444)' } });
            tip.textContent = '内嵌播放器加载失败，请点下方「打开视频目录」用系统播放器查看';
            if (v.parentNode) v.parentNode.insertBefore(tip, v.nextSibling);
            if (v.parentNode) v.parentNode.removeChild(v);
          });
          area.appendChild(v);
        } else if (f.kind === 'audio' || /\.(mp3|wav|ogg)$/i.test(f.path)) {
          area.appendChild(el('audio', { controls: 'controls', style: { width: '100%', marginTop: '6px' }, src: fileUrl(f.path) }));
        }
        area.appendChild(el('div', { class: 'hint', style: { marginTop: '4px' }, text: '已落盘: ' + f.path }));
      });
    }
    if (!r.ok && !r.error && !area.firstChild) {
      area.appendChild(el('div', { class: 'hint', text: '请求失败，未返回错误信息，请查看原始返回数据' }));
    }
    if (r.reasoning) {
      area.appendChild(el('details', {},
        el('summary', { text: '推理过程' }),
        el('div', { class: 'result-box', style: { marginTop: '6px' }, text: r.reasoning })
      ));
    }
    if (r.parseMismatch) {
      area.appendChild(el('div', { class: 'hint', style: { color: 'var(--error-color, #ef4444)', marginTop: '8px' }, text: '⚠ ' + (r.error || '协议解析不到正文，已展示原始返回') }));
    }
    var chips = $('result-chips');
    clear(chips);
    if (r.latencyMs) chips.appendChild(el('span', { class: 'chip', text: '耗时 ' + (r.latencyMs / 1000).toFixed(2) + 's' }));
    if (r.usage && r.usage.inputTokens != null) chips.appendChild(el('span', { class: 'chip', text: '输入 ' + r.usage.inputTokens + ' tok' }));
    if (r.usage && r.usage.outputTokens != null) chips.appendChild(el('span', { class: 'chip', text: '输出 ' + r.usage.outputTokens + ' tok' }));
    if (r.status) chips.appendChild(el('span', { class: 'chip', text: '状态 ' + r.status }));
    if (r.taskId) chips.appendChild(el('span', { class: 'chip', text: '任务 ' + r.taskId }));
    chips.appendChild(el('button', {
      class: 'chip', text: '复制结果',
      onclick: function () {
        var fallback = (r.files && r.files.length) ? r.files.map(function (f) { return f.path; }).join('\n') : (r.raw || '');
        copy(text || fallback);
      }
    }));
    $('raw-box').textContent = r.raw || '';
    if (r.chunks && r.chunks.length) renderChunks(r.chunks);
  }

  function renderChunks(chunks) {
    state.chunks = chunks;
    var d = $('chunks-details');
    d.style.display = '';
    $('chunks-summary').textContent = '原始分块数据 · ' + chunks.length + ' 个 chunk（展开查看每块原文）';
    $('chunks-box').textContent = chunks.map(function (c, i) { return '[' + (i + 1) + '] ' + c; }).join('\n');
  }

  // ---------- 请求日志（测试工具的可观测性） ----------
  var logLines = [];
  var logStarted = null;
  var logTimer = null;
  var logWarned = false;
  var lastEventAt = 0;

  function touchRequest() { lastEventAt = Date.now(); }

  function stamp() {
    var d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(function (n) { return String(n).padStart(2, '0'); }).join(':')
      + '.' + String(d.getMilliseconds()).padStart(3, '0');
  }

  function reqLog(msg, level) {
    var line = '[' + stamp() + '] ' + (level ? '[' + level + '] ' : '') + msg;
    logLines.push(line);
    if (logLines.length > 200) logLines.shift();
    var box = $('req-log');
    if (box) { box.textContent = logLines.join('\n'); box.scrollTop = box.scrollHeight; }
    // 同步写入后端统一日志 app.log
    invoke('llm_test_log_frontend', { message: line }).catch(function () {});
  }

  function beginRequest(label, noWatch) {
    logStarted = Date.now();
    lastEventAt = logStarted;
    logWarned = false;
    reqLog('=== ' + label + ' ===');
    var preview = ($('req-preview').textContent || '').split('\n')[0];
    if (preview.indexOf(' ') > 0) reqLog(preview);
    clearInterval(logTimer);
    logTimer = setInterval(function () {
      var ms = Date.now() - logStarted;
      $('req-elapsed').textContent = '已用 ' + (ms / 1000).toFixed(1) + 's';
      if (!noWatch && Date.now() - lastEventAt >= 10000 && !logWarned) {
        logWarned = true;
        reqLog('已超过 10 秒仍未返回：后端单次请求超时设为 10 秒（需重启后端生效），若仍无响应请检查网络/接口地址', 'WARN');
        $('btn-send').disabled = false;
      }
    }, 200);
  }

  function endRequest() {
    clearInterval(logTimer);
    logTimer = null;
    if (logStarted != null) $('req-elapsed').textContent = '本次 ' + ((Date.now() - logStarted) / 1000).toFixed(2) + 's';
  }

  function statusText(text, color) {
    $('result-status').textContent = text;
    $('result-status').style.color = color || 'var(--text-muted)';
  }

  function logResponse(r) {
    if (!r) return;
    reqLog('响应: ok=' + r.ok + (r.latencyMs ? ' · 后端耗时 ' + (r.latencyMs / 1000).toFixed(2) + 's' : ''));
    if (r.error) reqLog('错误: ' + r.error, 'ERR');
    if (r.raw) reqLog('原始返回 ' + r.raw.length + ' 字符' + (r.raw.length > 300 ? '，前 300 字符: ' + r.raw.slice(0, 300) : ''));
  }

  function sendOnce() {
    var args = buildArgs();
    if (!args) return;
    var btn = $('btn-send');
    btn.disabled = true;
    beginRequest('非流式测试 · ' + state.type + (state.model ? ' · ' + state.model.id : ''));
    statusText('请求中…');
    $('result-area').innerHTML = '<span class="spinner"></span> 请求中…（请查看上方请求日志）';
    clear($('result-chips'));
    $('raw-box').textContent = '';
    invoke('llm_test_run', { args: args }).then(function (r) {
      endRequest(); logResponse(r); renderResult(r);
      if (!r.ok) { statusText('失败', 'var(--error-color, #ef4444)'); toast(r.error || '请求失败', 'err'); }
      btn.disabled = false;
    }).catch(function (e) {
      endRequest();
      var msg = e.message || String(e);
      reqLog('调用出错: ' + msg, 'ERR');
      $('result-area').textContent = '出错: ' + msg;
      statusText('失败', 'var(--error-color, #ef4444)');
      toast('请求出错', 'err');
      btn.disabled = false;
    });
  }

  function sendStream() {
    var args = buildArgs();
    if (!args) return;
    var btn = $('btn-send');
    btn.disabled = true;
    var area = $('result-area');
    clear(area);
    state.chunks = [];
    $('chunks-details').style.display = 'none';
    clear($('result-chips'));
    statusText('生成中…');
    beginRequest('流式测试 · ' + state.type + (state.model ? ' · ' + state.model.id : ''));
    var answerNode = el('span');
    var reasoningParts = [];
    area.appendChild(answerNode);
    var gotReasoning = false;

    var ch = new Channel();
    ch.onmessage = function (e) {
      // Tauri v2 的 Channel 直接回调消息体；兼容旧式 { payload } 包装
      var ev = (e && e.payload !== undefined) ? e.payload : e;
      if (ev.type === 'chunk') {
        touchRequest();
        state.chunks.push(ev.raw);
        if (state.chunks.length === 1) reqLog('收到首个 chunk');
        var d = $('chunks-details');
        d.style.display = '';
        $('chunks-summary').textContent = '原始分块数据 · ' + state.chunks.length + ' 个 chunk（生成中…）';
        $('chunks-box').textContent = state.chunks.map(function (c, i) { return '[' + (i + 1) + '] ' + c; }).join('\n');
      } else if (ev.type === 'delta') {
        touchRequest();
        if (!gotReasoning && !answerNode.textContent && !ev.reasoning) reqLog('收到首个正文 delta');
        answerNode.textContent += ev.text || '';
        if (ev.reasoning) { gotReasoning = true; reasoningParts.push(ev.reasoning); }
      } else if (ev.type === 'done') {
        endRequest();
        var r = ev.result;
        logResponse(r);
        reqLog('流式完成 · ' + state.chunks.length + ' 个 chunk');
        statusText(r.parseMismatch ? '协议未匹配' : '完成');
        $('raw-box').textContent = r.raw || '';
        var chips = $('result-chips'); clear(chips);
        if (r.latencyMs) chips.appendChild(el('span', { class: 'chip', text: '耗时 ' + (r.latencyMs / 1000).toFixed(2) + 's' }));
        chips.appendChild(el('button', { class: 'chip', text: '复制结果', onclick: function () { copy(answerNode.textContent); } }));
        if (gotReasoning) {
          area.appendChild(el('details', {},
            el('summary', { text: '推理过程' }),
            el('div', { class: 'result-box', style: { marginTop: '6px' }, text: reasoningParts.join('') })
          ));
        }
        if (r.parseMismatch) {
          area.appendChild(el('div', { class: 'hint', style: { color: 'var(--error-color, #ef4444)', marginTop: '8px' }, text: '⚠ ' + (r.error || '流式未解析出正文，请查看原始分块数据') }));
        }
        $('chunks-summary').textContent = '原始分块数据 · ' + state.chunks.length + ' 个 chunk（展开查看每块原文）';
        btn.disabled = false;
      } else if (ev.type === 'error') {
        endRequest();
        reqLog('流式失败: ' + ev.error, 'ERR');
        area.textContent = '失败: ' + ev.error;
        statusText('失败', 'var(--error-color, #ef4444)');
        toast(ev.error, 'err');
        btn.disabled = false;
      }
    };
    invoke('llm_test_stream_text', { args: args, channel: ch }).catch(function (e) {
      endRequest();
      reqLog('流式调用出错: ' + (e.message || e), 'ERR');
      area.textContent = '出错: ' + (e.message || e);
      btn.disabled = false;
    });
  }

  // ---------- 视频 ----------
  function sendVideo() {
    var args = buildArgs();
    if (!args) return;
    var body;
    try { body = JSON.parse(args.body); } catch (e) { body = {}; }
    var taskKey = 'vtask_' + Date.now().toString(36);
    state.videoTaskKey = taskKey;
    state.videoRounds = [];
    var timeline = $('video-timeline');
    clear(timeline);
    $('video-card').style.display = '';
    $('video-task-status').textContent = '提交中…';
    $('btn-video-manual').disabled = true;
    statusText('提交中…');
    $('result-area').innerHTML = '<span class="spinner"></span> 提交视频任务中…';
    clear($('result-chips'));
    $('raw-box').textContent = '';
    beginRequest('视频提交 · ' + (state.model ? state.model.id : ''), true);
    var btn = $('btn-send');
    btn.disabled = true;

    invoke('llm_test_video_submit', {
      args: {
        providerId: args.providerId, protocolId: args.protocolId, modelId: args.modelId,
        body: args.body, endpointPath: args.endpointPath, taskKey: taskKey, parseOverrides: null
      }
    }).then(function (sub) {
      if (!sub.ok) {
        reqLog('提交失败原始返回: ' + String(sub.raw || '').slice(0, 800), 'ERR');
        throw new Error(sub.error || '提交失败');
      }
      reqLog('任务已提交: ' + sub.taskId + '，开始轮询');
      $('video-task-status').textContent = '任务 ' + sub.taskId + ' · 轮询中…';
      state.videoTask = {
        providerId: args.providerId, protocolId: args.protocolId, modelId: args.modelId,
        taskId: sub.taskId, endpointPath: args.endpointPath || '', pollPath: args.pollPath || ''
      };
      $('btn-video-manual').disabled = false;
      statusText('轮询中…');
      $('result-area').textContent = '任务已提交：' + sub.taskId + '\n正在轮询任务状态…';
      $('raw-box').textContent = sub.raw || '';
      var ch = new Channel();
      ch.onmessage = function (e) {
        var ev = (e && e.payload !== undefined) ? e.payload : e;
        if (ev.type === 'round') {
          touchRequest();
          state.videoRounds.push(ev);
          reqLog('轮询第 ' + ev.index + ' 轮 · ' + ev.status + (ev.progress != null ? ' · ' + Math.round(ev.progress) + '%' : ''));
          renderVideoRound(ev, timeline);
          $('video-task-status').textContent = '任务 ' + sub.taskId + ' · 第 ' + ev.index + ' 轮 · ' + ev.status + (ev.progress != null ? ' (' + Math.round(ev.progress) + '%)' : '');
          statusText('轮询中 · 第 ' + ev.index + ' 轮 · ' + ev.status);
          $('result-area').textContent = '任务 ID：' + sub.taskId + '\n第 ' + ev.index + ' 轮：' + (ev.status || '(未解析到状态)') + (ev.progress != null ? ' · ' + Math.round(ev.progress) + '%' : '') + '\n等待任务完成…';
        } else if (ev.type === 'done') {
          endRequest();
          var r = ev.result;
          logResponse(r);
          reqLog('视频任务结束 · 共 ' + state.videoRounds.length + ' 轮轮询');
          $('video-task-status').textContent = r.ok ? '完成' : '失败';
          statusText(r.ok ? '完成' : '失败', r.ok ? 'var(--text-muted)' : 'var(--error-color, #ef4444)');
          r.taskId = sub.taskId;
          renderResult(r);
          if (!r.ok) toast(r.error || '视频任务失败', 'err');
          btn.disabled = false;
          $('btn-video-manual').disabled = true;
        } else if (ev.type === 'error') {
          endRequest();
          reqLog('视频任务失败: ' + ev.error, 'ERR');
          $('video-task-status').textContent = '失败: ' + ev.error;
          statusText('失败', 'var(--error-color, #ef4444)');
          var unfinished = /仍未完成/.test(ev.error || '');
          $('result-area').textContent = '失败: ' + ev.error + (unfinished ? '\n\n可点击下方「手动轮询」再查一次（使用同一 task_id，不会重复提交或重复计费）；若任务已完成会自动下载并展示视频。' : '');
          timeline.appendChild(el('div', { class: 'hint', style: { color: 'var(--error-color, #ef4444)' }, text: ev.error }));
          toast(ev.error, 'err');
          btn.disabled = false;
          $('btn-video-manual').disabled = !state.videoTask;
        }
      };
      var interval = parseInt((formValues.interval || '5'), 10) || 5;
      var maxRounds = parseInt((formValues.max_rounds || '60'), 10) || 60;
      return invoke('llm_test_video_poll', {
        args: {
          providerId: args.providerId, protocolId: args.protocolId, modelId: args.modelId,
          taskId: sub.taskId, taskKey: taskKey, body: '', endpointPath: args.endpointPath || '',
          endpointPollPath: args.pollPath || '',
          intervalSecs: interval, maxRounds: maxRounds, parseOverrides: null
        },
        channel: ch
      });
    }).catch(function (e) {
      endRequest();
      reqLog('视频流程出错: ' + (e.message || e), 'ERR');
      $('video-task-status').textContent = '失败';
      statusText('失败', 'var(--error-color, #ef4444)');
      $('result-area').textContent = '失败: ' + (e.message || String(e));
      timeline.appendChild(el('div', { class: 'hint', style: { color: 'var(--error-color, #ef4444)' }, text: e.message || String(e) }));
      toast('视频任务出错', 'err');
      btn.disabled = false;
    });
  }

  function manualVideoPoll() {
    var vt = state.videoTask;
    if (!vt) {
      // 页面刷新/重启后没有上次任务上下文时，允许直接输入 task_id 查询
      var tid = window.prompt('输入要查询的任务 ID（使用当前供应商 / 协议 / 模型）');
      if (!tid || !tid.trim()) return;
      if (!provider() || !protocol()) return toast('请先选择供应商和协议', 'err');
      vt = state.videoTask = {
        providerId: state.providerId, protocolId: state.protocolId,
        modelId: state.model ? state.model.id : '', taskId: tid.trim(),
        endpointPath: $('req-path') ? $('req-path').value.trim() : '',
        pollPath: $('req-poll-path') ? $('req-poll-path').value.trim() : ''
      };
    }
    var btn = $('btn-video-manual');
    btn.disabled = true;
    statusText('手动轮询中…');
    reqLog('=== 手动轮询 · ' + vt.taskId + ' ===');
    invoke('llm_test_video_check', {
      args: {
        providerId: vt.providerId, protocolId: vt.protocolId, modelId: vt.modelId,
        taskId: vt.taskId, body: '',
        endpointPath: vt.endpointPath || '', endpointPollPath: vt.pollPath || '',
        parseOverrides: null
      }
    }).then(function (r) {
      logResponse(r);
      if (r.raw) $('raw-box').textContent = r.raw;
      var proto = state.protocols.find(function (p) { return p.id === vt.protocolId; });
      var rules = (proto && proto.parse) || {};
      var st = r.status || '';
      var success = !!rules.status_success && st.toLowerCase() === String(rules.status_success).toLowerCase();
      var failedVals = String(rules.status_failed || '').split(/[,|]/).map(function (s) { return s.trim(); }).filter(Boolean);
      var failed = failedVals.some(function (v) { return v.toLowerCase() === st.toLowerCase(); });
      if (success || failed) {
        $('video-task-status').textContent = '任务 ' + vt.taskId + ' · ' + st;
        r.taskId = vt.taskId;
        renderResult(r);
        statusText(r.ok ? '完成' : '失败', r.ok ? 'var(--text-muted)' : 'var(--error-color, #ef4444)');
        if (!r.ok) toast(r.error || '视频任务失败', 'err');
        reqLog('手动轮询结束: ' + st + (r.files && r.files.length ? ' · 已下载 ' + r.files.length + ' 个文件' : ''), r.ok ? '' : 'ERR');
        btn.disabled = (r.files && r.files.length) || !r.ok;
      } else if (!r.ok) {
        statusText('失败', 'var(--error-color, #ef4444)');
        $('result-area').textContent = '手动轮询失败: ' + (r.error || '未知错误');
        reqLog('手动轮询失败: ' + (r.error || ''), 'ERR');
        btn.disabled = false;
      } else {
        statusText('轮询中 · ' + (st || '未知状态'));
        $('video-task-status').textContent = '任务 ' + vt.taskId + ' · ' + (st || '未知状态');
        $('result-area').textContent = '任务 ID：' + vt.taskId + '\n当前状态：' + (st || '(未解析到状态)') + (r.progress != null ? ' · ' + Math.round(r.progress) + '%' : '') + '\n任务尚未完成，可稍后再次点击「手动轮询」';
        reqLog('手动轮询: 状态 ' + (st || '未知'));
        btn.disabled = false;
      }
    }).catch(function (e) {
      reqLog('手动轮询出错: ' + (e.message || e), 'ERR');
      statusText('失败', 'var(--error-color, #ef4444)');
      $('result-area').textContent = '手动轮询出错: ' + (e.message || e);
      btn.disabled = false;
    });
  }

  function renderVideoRound(ev, timeline) {
    var item = el('div', { class: 'tl-item' });
    item.appendChild(el('div', { class: 'tl-dot' }));
    item.appendChild(el('div', { class: 'row', style: { justifyContent: 'space-between' } },
      el('span', { class: 'hint', style: { margin: 0 }, text: '#' + ev.index + ' · ' + ev.status + (ev.progress != null ? ' · ' + Math.round(ev.progress) + '%' : '') }),
      el('span', { class: 'badge', text: 'HTTP 200' })
    ));
    item.appendChild(el('details', {},
      el('summary', { text: '请求 / 响应原始数据' }),
      el('div', { class: 'json-box', style: { marginTop: '6px' } },
        el('div', { text: 'REQ  ' + ev.request }),
        el('div', { text: 'RES  ' + ev.response })
      )
    ));
    timeline.appendChild(item);
    timeline.parentElement.scrollTop = timeline.parentElement.scrollHeight;
  }

  // ---------- 协议编辑器 ----------
  var PROTO_CATS = [
    { id: 'text', label: '文本' },
    { id: 'video', label: '视频' },
    { id: 'image', label: '图像' },
    { id: 'audio', label: '音频' },
    { id: 'embedding', label: 'Embedding' },
    { id: 'other', label: '其他' }
  ];
  function protoCatLabel(id) {
    var c = PROTO_CATS.find(function (x) { return x.id === id; });
    return c ? c.label : (id || '文本');
  }
  // [字段, 标签, 适用分类]（字段名与后端 ParseRules 保持一致，snake_case）
  var PROTO_EDIT_DEFS = [
    ['content', '正文', 'text'],
    ['reasoning', '推理内容', 'text'],
    ['delta', '流式增量', 'text'],
    ['delta_reasoning', '流式推理', 'text'],
    ['input_tokens', '输入 token', 'text'],
    ['output_tokens', '输出 token', 'text'],
    ['image_urls', '图片 URL', 'text'],
    ['audio_url', '音频 URL', 'text'],
    ['vectors', '向量', 'text'],
    ['models', '模型列表', 'any'],
    ['task_id', '任务 ID', 'video'],
    ['status', '任务状态', 'video'],
    ['progress', '进度', 'video'],
    ['result_url', '结果 URL', 'video'],
    ['status_success', '成功状态值', 'video'],
    ['status_failed', '失败状态值（多个用逗号分隔）', 'video']
  ];

  function openProtocolEditor() {
    openModal(function (modal, close) {
      var cur = state.protocols.find(function (p) { return p.id === state.protocolId; }) || state.protocols[0];
      var sel = el('select');
      state.protocols.forEach(function (p) {
        sel.appendChild(el('option', { value: p.id, text: p.name + ' [' + protoCatLabel(p.category) + ']' + (p.builtin ? '（预设）' : '（自定义）') }));
      });
      sel.value = cur.id;
      var nameInput = el('input', { type: 'text', placeholder: '协议名称' });
      var catSel = el('select');
      PROTO_CATS.forEach(function (c) { catSel.appendChild(el('option', { value: c.id, text: c.label })); });
      var fields = {};
      var sample = el('textarea', { rows: 4, placeholder: '粘贴一段样例响应 JSON 或 SSE 原文' });
      sample.className = 'mono';
      var preview = el('div', { class: 'json-box', text: '点击「预览解析」查看提取结果' });
      var saveArea = el('div');
      var delBtn = el('button', {
        class: 'btn danger', text: '删除该自定义协议',
        onclick: function () {
          if (!cur || cur.builtin) return;
          if (!window.confirm('删除自定义协议「' + cur.name + '」？')) return;
          invoke('llm_test_remove_protocol', { id: cur.id }).then(function () {
            toast('已删除', 'ok'); close(); loadProtocols();
          }).catch(function (e) { toast('删除失败: ' + (e.message || e), 'err'); });
        }
      });

      function showDefs(cat) {
        return PROTO_EDIT_DEFS.filter(function (d) {
          if (cat === 'other') return true;
          return d[2] === 'any' || d[2] === cat;
        });
      }

      function renderRules(p) {
        cur = p;
        nameInput.value = p.name || '';
        catSel.value = p.category || 'text';
        delBtn.style.display = p.builtin ? 'none' : '';
        clear(saveArea);
        fields = {};
        showDefs(catSel.value).forEach(function (d) {
          var key = d[0], label = d[1];
          var input = el('input', { type: 'text', class: 'mono' });
          input.value = (p.parse && p.parse[key]) || '';
          fields[key] = input;
          saveArea.appendChild(el('label', { class: 'lbl', text: label }));
          saveArea.appendChild(input);
        });
        if (!p.builtin) {
          saveArea.appendChild(el('button', {
            class: 'btn primary sm', style: { marginTop: '12px' }, text: '保存该协议的解析规则',
            onclick: function () {
              var np = JSON.parse(JSON.stringify(p));
              np.name = nameInput.value.trim() || p.name;
              np.category = catSel.value;
              np.parse = collectParse(p.parse);
              invoke('llm_test_save_protocol', { protocol: np }).then(function () {
                toast('已保存', 'ok'); close(); loadProtocols();
              }).catch(function (e) { toast('保存失败: ' + (e.message || e), 'err'); });
            }
          }));
        } else {
          saveArea.appendChild(el('div', { class: 'hint', style: { marginTop: '8px' }, text: '预设协议只读；点「另存为自定义协议」后可修改并保存。' }));
        }
      }
      function collectParse(base) {
        var o = JSON.parse(JSON.stringify(base || {}));
        Object.keys(fields).forEach(function (k) { o[k] = fields[k].value.trim(); });
        return o;
      }
      sel.addEventListener('change', function () {
        renderRules(state.protocols.find(function (p) { return p.id === sel.value; }) || cur);
      });
      catSel.addEventListener('change', function () {
        var vals = collectParse(cur.parse);
        var tmp = JSON.parse(JSON.stringify(cur));
        tmp.parse = vals;
        tmp.category = catSel.value;
        var keepName = nameInput.value;
        renderRules(tmp);
        nameInput.value = keepName;
      });

      modal.appendChild(el('h3', { text: '协议解析规则' }));
      modal.appendChild(el('p', { class: 'sub', text: '协议按分类归入对应测试类型（文本/视频/图像等），JSONPath 规则决定如何从原始响应里提取正文、任务 ID、状态、结果地址等' }));
      modal.appendChild(el('label', { class: 'lbl', text: '协议' })); modal.appendChild(sel);
      modal.appendChild(el('div', { class: 'grid2' },
        el('div', {},
          el('label', { class: 'lbl', text: '协议名称' }), nameInput,
          el('label', { class: 'lbl', text: '协议分类' }), catSel
        ),
        el('div', {})
      ));
      modal.appendChild(el('div', { class: 'grid2', style: { marginTop: '4px' } },
        el('div', {},
          el('label', { class: 'lbl', text: '解析规则（字段 → JSONPath）' }),
          saveArea
        ),
        el('div', {},
          el('label', { class: 'lbl', text: '样例响应 · 实时预览' }),
          sample,
          el('button', {
            class: 'btn sm', style: { marginTop: '8px' }, text: '预览解析',
            onclick: function () {
              var rules = collectParse(cur.parse);
              invoke('llm_test_preview_parse', { sample: sample.value, rules: rules }).then(function (r) {
                if (!r.ok) { preview.textContent = r.error || '未解析出字段'; return; }
                preview.textContent = Object.keys(r.fields).map(function (k) { return k + '  →  ' + r.fields[k]; }).join('\n');
              }).catch(function (e) { preview.textContent = '出错: ' + (e.message || e); });
            }
          }),
          preview
        )
      ));
      modal.appendChild(el('div', { class: 'footer' },
        delBtn,
        el('button', {
          class: 'btn', text: '另存为自定义协议',
          onclick: function () {
            var np = JSON.parse(JSON.stringify(cur));
            np.id = 'custom_' + Date.now().toString(36);
            np.name = nameInput.value.trim() || ('自定义协议 ' + new Date().toLocaleTimeString());
            np.category = catSel.value;
            np.builtin = false;
            np.parse = collectParse(cur.parse);
            invoke('llm_test_save_protocol', { protocol: np }).then(function () {
              toast('已另存为自定义协议', 'ok');
              close();
              loadProtocols().then(function () {
                state.protocolId = np.id;
                renderProtocols();
                regenerateBody();
              });
            }).catch(function (e) { toast('失败: ' + (e.message || e), 'err'); });
          }
        }),
        el('button', { class: 'btn primary', onclick: close, text: '关闭' })
      ));
      renderRules(cur);
    });
  }

  function loadProtocols() {
    return invoke('llm_test_list_protocols').then(function (list) {
      state.protocols = list;
      if (!list.find(function (p) { return p.id === state.protocolId; })) state.protocolId = list.length ? list[0].id : '';
      ensureProtocolForType();
      renderProtocols();
      regenerateBody();
    }).catch(function (e) { toast('加载协议失败: ' + (e.message || e), 'err'); });
  }

  // ---------- 其它操作 ----------
  function copy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制', 'ok'); }).catch(function () { fallbackCopy(text); });
    } else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    var ta = el('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('已复制', 'ok'); } catch (e) { toast('复制失败', 'err'); }
    document.body.removeChild(ta);
  }

  // ---------- 后端日志查看 ----------
  function openBackendLog() {
    openModal(function (modal, close) {
      var info = el('div', { class: 'hint', text: '日志路径加载中…' });
      var box = el('div', { class: 'json-box', style: { minHeight: '220px', maxHeight: '52vh' }, text: '加载中…' });
      function load() {
        invoke('llm_test_read_log', { tail: 400 }).then(function (r) {
          info.textContent = '日志文件：' + r.path + '（' + r.size + ' 字节，仅显示末尾 400 行）';
          box.textContent = r.content || '暂无日志（还没有发起过请求或尚未写入）';
          box.scrollTop = box.scrollHeight;
        }).catch(function (e) {
          box.textContent = '读取失败: ' + (e.message || e);
        });
      }
      modal.appendChild(el('h3', { text: '后端日志' }));
      modal.appendChild(el('p', { class: 'sub', text: '统一写入数据目录下 logs/app.log（前后端日志同文件，超过 2MB 自动轮转为 .1）' }));
      modal.appendChild(info);
      modal.appendChild(box);
      modal.appendChild(el('div', { class: 'footer' },
        el('button', { class: 'btn sm', text: '刷新', onclick: load }),
        el('button', { class: 'btn sm', text: '复制全部', onclick: function () { copy(box.textContent); } }),
        el('button', { class: 'btn sm', text: '打开日志目录', onclick: function () { invoke('llm_test_open_log_dir').catch(function (e) { toast(e.message || String(e), 'err'); }); } }),
        el('button', { class: 'btn primary', text: '关闭', onclick: close })
      ));
      load();
    });
  }

  function bind() {
    $('btn-add-provider').onclick = function () { openProviderEditor(); };
    $('btn-fetch-models').onclick = fetchModels;
    $('btn-manual-model').onclick = addManualModel;
    $('model-search').oninput = function () {
      state.modelQuery = this.value;
      renderModels();
    };
    $('model-search').onkeydown = function (e) {
      if (e.key === 'Escape') { this.value = ''; state.modelQuery = ''; renderModels(); }
    };
    $('btn-send').onclick = send;
    $('btn-proto-editor').onclick = openProtocolEditor;
    $('btn-backend-log').onclick = openBackendLog;
    $('btn-regen-body').onclick = regenerateBody;
    $('btn-clear-log').onclick = function () { logLines = []; $('req-log').textContent = '已清空'; };
    $('req-path').oninput = updateRequestPreview;
    $('req-body').oninput = updateRequestPreview;
    $('chk-stream').onchange = regenerateBody;
    $('btn-copy-raw').onclick = function () { copy($('raw-box').textContent); };
    $('btn-open-dir').onclick = function () { invoke('llm_test_open_artifact_dir', {}).catch(function (e) { toast(e.message || String(e), 'err'); }); };
    $('btn-open-videos').onclick = function () { invoke('llm_test_open_artifact_dir', { kind: 'videos' }).catch(function (e) { toast(e.message || String(e), 'err'); }); };
    $('btn-video-cancel').onclick = function () {
      if (!state.videoTaskKey) return;
      invoke('llm_test_video_cancel', { taskKey: state.videoTaskKey }).then(function () {
        toast('已请求停止轮询'); $('video-task-status').textContent = '正在停止…';
      }).catch(function (e) { toast(e.message || String(e), 'err'); });
    };
    $('btn-video-manual').onclick = function () {
      if (!state.videoTask && state.type !== 'video') return toast('手动轮询仅用于视频任务', 'err');
      manualVideoPoll();
    };
    $('btn-export-video').onclick = function () {
      var text = JSON.stringify(state.videoRounds, null, 2);
      copy(text);
    };
  }

  function init() {
    bind();
    renderTypeTabs();
    updateTypeVisibility();
    Promise.all([loadProtocols(), loadProviders()]).then(function () {
      renderTypeTabs();
      renderForm();
    });
    window.addEventListener('message', function (e) {
      if (!e.data) return;
      if (e.data.type === 'themeChange' && global.ThemeManager) {
        ThemeManager.applyTheme(e.data.theme);
      } else if (e.data.type === 'fontChange' && global.ThemeManager) {
        ThemeManager.applyFonts(e.data.fontSans, e.data.fontMono);
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
