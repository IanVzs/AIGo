/*
 * Copyright (c) 2026 IanVzs. All rights reserved.
 */

/**
 * Chat 本地智能体权限设置。
 *
 * 管理默认审批策略、可信目录和永久信任规则。真正的路径/命令安全检查仍在
 * Tauri 后端执行，这里只负责可见配置和撤销入口。
 */
(function (global) {
  'use strict';

  var state = {
    settings: null,
    loading: false,
    skills: [],
    mcpTools: {},
    skillCollapsed: new Set(), // 记住按目录折叠的状态（key 为规范化目录），跨重渲染保留
    mcpExpanded: new Set() // 记住哪些 MCP server 的工具列表处于展开态
  };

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
      } else node.setAttribute(k, v);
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

  function toast(message) {
    var old = document.querySelector('.agent-toast');
    if (old) old.remove();
    var node = el('div', { class: 'agent-toast' }, message);
    document.body.appendChild(node);
    requestAnimationFrame(function () { node.classList.add('show'); });
    setTimeout(function () {
      node.classList.remove('show');
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 160);
    }, 1800);
  }

  function approvalLabel(mode) {
    if (mode === 'always_confirm') return '每次工具调用都确认';
    if (mode === 'session_trust_first') return '优先使用会话/永久信任';
    return '读自动，写文件/命令确认';
  }

  async function load() {
    var api = SettingsTauri.getApi();
    state.loading = true;
    render();
    try {
      state.settings = await api.invoke('agent_get_settings');
      try {
        state.skills = await api.invoke('agent_scan_skills');
      } catch (_) {
        state.skills = [];
      }
    } catch (e) {
      state.settings = {
        approval_mode: 'read_auto_write_confirm',
        trusted_dirs: [],
        permanent_trusts: [],
        skill_dirs: [],
        mcp_servers: []
      };
      toast('加载智能体设置失败：' + e);
    } finally {
      state.loading = false;
      render();
    }
  }

  async function save(next) {
    var api = SettingsTauri.getApi();
    state.settings = await api.invoke('agent_save_settings', { settings: next });
    render();
  }

  function settingsCopy() {
    return {
      approval_mode: state.settings.approval_mode || 'read_auto_write_confirm',
      trusted_dirs: (state.settings.trusted_dirs || []).slice(),
      permanent_trusts: (state.settings.permanent_trusts || []).slice(),
      skill_dirs: (state.settings.skill_dirs || []).slice(),
      mcp_servers: (state.settings.mcp_servers || []).map(function (s) {
        return {
          id: s.id,
          name: s.name,
          command: s.command,
          args: (s.args || []).slice(),
          cwd: s.cwd || null,
          env: Object.assign({}, s.env || {}),
          enabled: s.enabled !== false
        };
      })
    };
  }

  function renderPolicy(root) {
    var select = el('select', { class: 'setting-select agent-policy-select' },
      el('option', { value: 'always_confirm' }, approvalLabel('always_confirm')),
      el('option', { value: 'read_auto_write_confirm' }, approvalLabel('read_auto_write_confirm')),
      el('option', { value: 'session_trust_first' }, approvalLabel('session_trust_first'))
    );
    select.value = state.settings.approval_mode || 'read_auto_write_confirm';
    select.onchange = async function () {
      var next = settingsCopy();
      next.approval_mode = select.value;
      await save(next);
      toast('已保存审批策略');
    };

    root.appendChild(el('div', { class: 'agent-card' },
      el('div', { class: 'agent-card-main' },
        el('div', { class: 'setting-label' }, '默认审批策略'),
        el('div', { class: 'setting-description' }, '后端仍会拦截高风险命令；永久信任不会跳过安全检查。')
      ),
      select
    ));
  }

  function renderTrustedDirs(root) {
    var list = el('div', { class: 'agent-list' });
    (state.settings.trusted_dirs || []).forEach(function (dir) {
      var row = el('div', { class: 'agent-list-row' },
        el('code', null, dir),
        el('button', {
          class: 'agent-mini-btn danger',
          onclick: async function () {
            var next = settingsCopy();
            next.trusted_dirs = next.trusted_dirs.filter(function (x) { return x !== dir; });
            await save(next);
            toast('已移除可信目录');
          }
        }, '移除')
      );
      list.appendChild(row);
    });
    if (!list.children.length) list.appendChild(el('div', { class: 'agent-empty' }, '暂无可信目录'));

    root.appendChild(el('div', { class: 'agent-panel' },
      el('div', { class: 'agent-panel-head' },
        el('div', null,
          el('div', { class: 'setting-label' }, '可信目录'),
          el('div', { class: 'setting-description' }, '智能体只允许在这些目录及应用数据目录内读写文件。执行命令的 cwd 不在此限制内；未指定或使用 /、/tmp 时会落到用户家目录。')
        ),
        el('button', {
          class: 'setting-path-btn',
          onclick: addTrustedDir
        }, '添加目录')
      ),
      list
    ));
  }

  async function addTrustedDir() {
    try {
      var api = SettingsTauri.getApi();
      var picked = await api.dialogOpen({ directory: true, multiple: false });
      if (!picked) return;
      var dir = Array.isArray(picked) ? picked[0] : picked;
      var next = settingsCopy();
      if (next.trusted_dirs.indexOf(dir) === -1) next.trusted_dirs.push(dir);
      await save(next);
      toast('已添加可信目录');
    } catch (e) {
      toast('添加目录失败：' + e);
    }
  }

  function renderTrustRules(root) {
    var rules = state.settings.permanent_trusts || [];
    var list = el('div', { class: 'agent-list' });
    rules.forEach(function (rule) {
      list.appendChild(el('div', { class: 'agent-list-row trust' },
        el('div', { class: 'agent-rule-text' },
          el('strong', null, rule.tool || 'tool'),
          el('code', null, rule.pattern || ''),
          rule.cwd ? el('small', null, 'cwd: ' + rule.cwd) : null
        ),
        el('button', {
          class: 'agent-mini-btn danger',
          onclick: async function () {
            var api = SettingsTauri.getApi();
            state.settings = await api.invoke('agent_forget_trust', { id: rule.id });
            render();
            toast('已移除永久信任');
          }
        }, '移除')
      ));
    });
    if (!list.children.length) list.appendChild(el('div', { class: 'agent-empty' }, '暂无永久信任规则'));

    root.appendChild(el('div', { class: 'agent-panel' },
      el('div', { class: 'agent-panel-head' },
        el('div', null,
          el('div', { class: 'setting-label' }, '永久信任规则'),
          el('div', { class: 'setting-description' }, '从 Chat 工具卡片选择“永久信任”后会出现在这里，可随时撤销。')
        )
      ),
      list
    ));
  }

  async function scanSkills() {
    var api = SettingsTauri.getApi();
    state.skills = await api.invoke('agent_scan_skills');
  }

  function normalizeDir(dir) {
    return String(dir || '').replace(/[\/\\]+$/, '');
  }

  // 把扫描到的 Skill（path 指向 SKILL.md）按配置目录归类，归到匹配的最长前缀目录下。
  function groupSkillsByDir(dirs, skills) {
    var groups = (dirs || []).map(function (d) {
      return { dir: d, key: normalizeDir(d), skills: [] };
    });
    (skills || []).forEach(function (s) {
      var p = s.path || '';
      var best = null;
      groups.forEach(function (g) {
        var hit = p === g.key || p.indexOf(g.key + '/') === 0 || p.indexOf(g.key + '\\') === 0;
        if (hit && (!best || g.key.length > best.key.length)) best = g;
      });
      if (best) best.skills.push(s);
    });
    groups.forEach(function (g) {
      g.skills.sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || '')); });
    });
    return groups;
  }

  function renderSkillDirs(root) {
    var dirs = (state.settings.skill_dirs || []);
    var skills = (state.skills || []);
    root.appendChild(el('div', { class: 'agent-panel' },
      el('div', { class: 'agent-panel-head' },
        el('div', null,
          el('div', { class: 'setting-label' }, 'Skills'),
          el('div', { class: 'setting-description' }, '扫描 Cursor / Claude 风格的 SKILL.md，Chat 会按问题自动注入匹配内容。')
        ),
        el('button', { class: 'setting-path-btn', onclick: openSkillManager }, '管理 Skill')
      ),
      el('div', { class: 'agent-stat-row' },
        el('span', { class: 'agent-stat' }, skills.length + ' 个 Skill'),
        el('span', { class: 'agent-stat' }, dirs.length + ' 个目录')
      )
    ));
  }

  function openSkillManager() {
    var backdrop = el('div', { class: 'ai-modal-backdrop' });
    var modal = el('div', { class: 'mgr-modal' });
    function close() {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
    }
    // 原生目录对话框用 Esc 取消时，不要连带关掉管理窗（见 SettingsTauri.shouldIgnoreEscape）
    function onKey(e) {
      if (e.key === 'Escape' && !SettingsTauri.shouldIgnoreEscape()) close();
    }
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop && !SettingsTauri.shouldIgnoreEscape()) close();
    });
    document.addEventListener('keydown', onKey);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    renderSkillManager(modal, close);
  }

  function renderSkillManager(modal, close) {
    clear(modal);
    var body = el('div', { class: 'mgr-modal-body' });
    function rerender() { renderSkillGroupsInto(body); }

    modal.appendChild(el('div', { class: 'mgr-modal-head' },
      el('div', { class: 'mgr-modal-title' }, 'Skill 管理'),
      el('div', { class: 'mgr-modal-actions' },
        el('button', { class: 'agent-mini-btn', onclick: function () { modalAddSkillDir(rerender); } }, '添加目录'),
        el('button', { class: 'agent-mini-btn', onclick: function () { modalRefreshSkills(rerender); } }, '刷新'),
        el('button', { class: 'mgr-modal-close', title: '关闭', onclick: close }, '×')
      )
    ));
    modal.appendChild(body);
    rerender();
  }

  function renderSkillGroupsInto(bodyEl) {
    clear(bodyEl);
    var dirs = (state.settings && state.settings.skill_dirs) || [];
    if (!dirs.length) {
      bodyEl.appendChild(el('div', { class: 'mgr-empty' }, '还没有 Skill 目录。点击右上角“添加目录”，选择包含 SKILL.md 的文件夹。'));
      return;
    }
    groupSkillsByDir(dirs, state.skills || []).forEach(function (g) {
      var collapsed = state.skillCollapsed.has(g.key);
      var caret = el('span', { class: 'skill-group-caret' }, collapsed ? '▸' : '▾');
      var groupBody = el('div', { class: 'skill-group-body' + (collapsed ? ' collapsed' : '') });
      g.skills.forEach(function (s) {
        groupBody.appendChild(el('div', { class: 'skill-card', title: s.path || '' },
          el('div', { class: 'skill-card-name' }, s.name || 'Skill'),
          el('div', { class: 'skill-card-desc' }, s.description || '（无描述）')
        ));
      });
      if (!g.skills.length) groupBody.appendChild(el('div', { class: 'mgr-empty small' }, '该目录下未发现 SKILL.md'));

      var header = el('div', { class: 'skill-group-head' },
        el('div', { class: 'skill-group-title' },
          caret,
          el('code', { class: 'skill-group-path' }, g.dir),
          el('span', { class: 'skill-group-count' }, g.skills.length + ' 个')
        ),
        el('button', {
          class: 'agent-mini-btn danger',
          onclick: function (e) { e.stopPropagation(); modalRemoveSkillDir(g.dir, function () { renderSkillGroupsInto(bodyEl); }); }
        }, '移除')
      );
      header.addEventListener('click', function () {
        var nowCollapsed = !groupBody.classList.contains('collapsed');
        groupBody.classList.toggle('collapsed', nowCollapsed);
        caret.textContent = nowCollapsed ? '▸' : '▾';
        if (nowCollapsed) state.skillCollapsed.add(g.key); else state.skillCollapsed.delete(g.key);
      });

      bodyEl.appendChild(el('div', { class: 'skill-group' }, header, groupBody));
    });
  }

  async function modalAddSkillDir(rerender) {
    try {
      var api = SettingsTauri.getApi();
      var picked = await api.dialogOpen({ directory: true, multiple: false });
      if (!picked) return;
      var dir = Array.isArray(picked) ? picked[0] : picked;
      var next = settingsCopy();
      if (next.skill_dirs.indexOf(dir) === -1) next.skill_dirs.push(dir);
      await save(next);
      await scanSkills();
      render();
      rerender();
      toast('已添加 Skill 目录');
    } catch (e) {
      toast('添加 Skill 目录失败：' + e);
    }
  }

  async function modalRemoveSkillDir(dir, rerender) {
    try {
      var next = settingsCopy();
      next.skill_dirs = next.skill_dirs.filter(function (x) { return x !== dir; });
      await save(next);
      await scanSkills();
      render();
      rerender();
      toast('已移除 Skill 目录');
    } catch (e) {
      toast('移除 Skill 目录失败：' + e);
    }
  }

  async function modalRefreshSkills(rerender) {
    try {
      await scanSkills();
      render();
      rerender();
      toast('已刷新 Skill 列表');
    } catch (e) {
      toast('刷新 Skill 失败：' + e);
    }
  }

  function renderMcpServers(root) {
    var servers = (state.settings.mcp_servers || []);
    var enabled = servers.filter(function (s) { return s.enabled !== false; }).length;
    root.appendChild(el('div', { class: 'agent-panel' },
      el('div', { class: 'agent-panel-head' },
        el('div', null,
          el('div', { class: 'setting-label' }, 'MCP Servers'),
          el('div', { class: 'setting-description' }, '配置 stdio MCP server，aigo 按命令把它作为本地子进程启动。Chat 通过 mcp_call 请求工具，仍走统一审批。')
        ),
        el('button', { class: 'setting-path-btn', onclick: openMcpManager }, '管理 MCP')
      ),
      el('div', { class: 'agent-stat-row' },
        el('span', { class: 'agent-stat' }, servers.length + ' 个 Server'),
        el('span', { class: 'agent-stat' }, enabled + ' 个已启用')
      )
    ));
  }

  function openMcpManager() {
    var backdrop = el('div', { class: 'ai-modal-backdrop' });
    var modal = el('div', { class: 'mgr-modal' });
    function close() {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
    }
    // 表单弹窗叠在管理弹窗之上时，Esc 只关表单；原生目录对话框取消时也不关管理窗。
    function onKey(e) {
      if (e.key !== 'Escape' || SettingsTauri.shouldIgnoreEscape()) return;
      if (document.querySelector('.mcp-form-backdrop')) return;
      close();
    }
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop && !SettingsTauri.shouldIgnoreEscape()) close();
    });
    document.addEventListener('keydown', onKey);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    renderMcpManager(modal, close);
  }

  function renderMcpManager(modal, close) {
    clear(modal);
    var body = el('div', { class: 'mgr-modal-body' });
    function rerender() { renderMcpCardsInto(body); }

    modal.appendChild(el('div', { class: 'mgr-modal-head' },
      el('div', { class: 'mgr-modal-title' }, 'MCP 管理'),
      el('div', { class: 'mgr-modal-actions' },
        el('button', { class: 'agent-mini-btn', onclick: function () { openMcpForm(null, rerender); } }, '添加 Server'),
        el('button', { class: 'mgr-modal-close', title: '关闭', onclick: close }, '×')
      )
    ));
    modal.appendChild(body);
    rerender();
  }

  function renderMcpCardsInto(bodyEl) {
    clear(bodyEl);
    var servers = (state.settings && state.settings.mcp_servers) || [];
    if (!servers.length) {
      bodyEl.appendChild(el('div', { class: 'mgr-empty' }, '还没有 MCP server。点击右上角“添加 Server”，填入启动命令（如 npx / node / python）。'));
      return;
    }
    servers.forEach(function (server) {
      var disabled = server.enabled === false;
      var tools = state.mcpTools[server.id] || [];
      var expanded = state.mcpExpanded.has(server.id);
      var cmd = [server.command].concat(server.args || []).join(' ');
      var envCount = server.env ? Object.keys(server.env).length : 0;

      var meta = el('div', { class: 'mcp-card-meta' });
      if (server.cwd) meta.appendChild(el('span', null, 'cwd: ' + server.cwd));
      if (envCount) meta.appendChild(el('span', null, 'env: ' + envCount + ' 项'));

      var toolsBody = el('div', { class: 'mcp-tools-body' + (expanded ? '' : ' collapsed') });
      tools.forEach(function (t) {
        toolsBody.appendChild(el('div', { class: 'mcp-tool', title: t.name || '' },
          el('div', { class: 'mcp-tool-name' }, t.name || 'tool'),
          t.description ? el('div', { class: 'mcp-tool-desc' }, t.description) : null
        ));
      });
      var caret = el('span', { class: 'mcp-tools-caret' }, expanded ? '▾' : '▸');
      var toolsHead = el('div', { class: 'mcp-tools-head' },
        caret,
        el('span', null, tools.length ? ('工具 (' + tools.length + ')') : '工具（点“刷新工具”获取）')
      );
      toolsHead.addEventListener('click', function () {
        if (!tools.length) { mcpRefreshTools(server.id, bodyEl); return; }
        var nowExpanded = toolsBody.classList.contains('collapsed');
        toolsBody.classList.toggle('collapsed', !nowExpanded);
        caret.textContent = nowExpanded ? '▾' : '▸';
        if (nowExpanded) state.mcpExpanded.add(server.id); else state.mcpExpanded.delete(server.id);
      });

      bodyEl.appendChild(el('div', { class: 'mcp-card' + (disabled ? ' disabled' : '') },
        el('div', { class: 'mcp-card-title' },
          el('span', { class: 'mcp-card-name' }, server.name || server.id),
          el('span', { class: 'mcp-card-id' }, server.id),
          disabled ? el('span', { class: 'mcp-badge off' }, '已禁用') : null
        ),
        el('div', { class: 'mcp-card-cmd' }, cmd),
        meta.children.length ? meta : null,
        el('div', { class: 'mcp-card-actions' },
          el('button', { class: 'agent-mini-btn', onclick: function () { mcpRefreshTools(server.id, bodyEl); } }, '刷新工具'),
          el('button', { class: 'agent-mini-btn', onclick: function () { mcpToggle(server.id, bodyEl); } }, disabled ? '启用' : '禁用'),
          el('button', { class: 'agent-mini-btn', onclick: function () { openMcpForm(server, function () { renderMcpCardsInto(bodyEl); }); } }, '编辑'),
          el('button', { class: 'agent-mini-btn danger', onclick: function () { mcpRemove(server.id, bodyEl); } }, '移除')
        ),
        el('div', { class: 'mcp-tools' }, toolsHead, toolsBody)
      ));
    });
  }

  async function mcpToggle(id, bodyEl) {
    try {
      var next = settingsCopy();
      next.mcp_servers.forEach(function (s) { if (s.id === id) s.enabled = s.enabled === false; });
      await save(next);
      renderMcpCardsInto(bodyEl);
    } catch (e) {
      toast('切换启用状态失败：' + e);
    }
  }

  async function mcpRemove(id, bodyEl) {
    try {
      var next = settingsCopy();
      next.mcp_servers = next.mcp_servers.filter(function (s) { return s.id !== id; });
      delete state.mcpTools[id];
      state.mcpExpanded.delete(id);
      await save(next);
      renderMcpCardsInto(bodyEl);
      toast('已移除 MCP server');
    } catch (e) {
      toast('移除 MCP server 失败：' + e);
    }
  }

  async function mcpRefreshTools(id, bodyEl) {
    try {
      var api = SettingsTauri.getApi();
      state.mcpTools[id] = await api.invoke('agent_mcp_list_tools', { serverId: id });
      state.mcpExpanded.add(id);
      renderMcpCardsInto(bodyEl);
      toast('已刷新 MCP tools');
    } catch (e) {
      toast('刷新 MCP tools 失败：' + e);
    }
  }

  // 添加 / 编辑 MCP server 的表单弹窗（叠在管理弹窗之上）。existing 为 null 表示新增。
  function openMcpForm(existing, onSaved) {
    var isEdit = !!existing;
    var originalId = isEdit ? existing.id : null;

    var backdrop = el('div', { class: 'ai-modal-backdrop mcp-form-backdrop' });
    var modal = el('div', { class: 'ai-modal' });
    function close() {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
    }
    function onKey(e) {
      if (e.key === 'Escape' && !SettingsTauri.shouldIgnoreEscape()) close();
    }
    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop && !SettingsTauri.shouldIgnoreEscape()) close();
    });
    document.addEventListener('keydown', onKey);

    var idInput = el('input', { type: 'text', value: existing ? existing.id : '', placeholder: 'filesystem' });
    var nameInput = el('input', { type: 'text', value: existing ? (existing.name || '') : '', placeholder: '显示名称（可空，默认用 id）' });
    var cmdInput = el('input', { type: 'text', value: existing ? (existing.command || '') : '', placeholder: 'npx / node / python' });
    var argsInput = el('textarea', { placeholder: '每行一个参数，例如：\n-y\n@modelcontextprotocol/server-filesystem\n/tmp' });
    argsInput.value = existing && existing.args ? existing.args.join('\n') : '';
    var cwdInput = el('input', { type: 'text', value: existing ? (existing.cwd || '') : '', placeholder: '工作目录（可空）' });
    var envInput = el('textarea', { placeholder: '每行一个 KEY=VALUE（可空）' });
    envInput.value = existing && existing.env
      ? Object.keys(existing.env).map(function (k) { return k + '=' + existing.env[k]; }).join('\n')
      : '';
    var enabledInput = el('input', { type: 'checkbox' });
    enabledInput.checked = existing ? existing.enabled !== false : true;

    function field(labelText, control, hint) {
      return el('div', { class: 'field' },
        el('label', null, labelText),
        control,
        hint ? el('div', { class: 'hint' }, hint) : null
      );
    }

    modal.appendChild(el('h3', null, isEdit ? '编辑 MCP Server' : '添加 MCP Server'));
    modal.appendChild(el('div', { class: 'sub' }, '仅 stdio MCP server：aigo 按命令把它作为本地子进程启动，用 JSON-RPC 通信，本身不连接任何远程服务。'));
    modal.appendChild(field('id（唯一标识，mcp_call 用）', idInput));
    modal.appendChild(field('显示名称', nameInput));
    modal.appendChild(field('启动命令', cmdInput, '只填可执行程序本身，参数放下面'));
    modal.appendChild(field('参数', argsInput, '每行一个，免去手写 JSON 的引号转义'));
    modal.appendChild(field('cwd', cwdInput));
    modal.appendChild(field('环境变量', envInput, '部分 server 需要 API key 等；每行 KEY=VALUE'));
    modal.appendChild(el('div', { class: 'field' },
      el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' } }, enabledInput, '启用')
    ));
    modal.appendChild(el('div', { class: 'footer' },
      el('button', { class: 'agent-mini-btn', onclick: close }, '取消'),
      el('button', { class: 'agent-mini-btn', onclick: function () { submit(); } }, '保存')
    ));

    async function submit() {
      var id = (idInput.value || '').trim();
      var command = (cmdInput.value || '').trim();
      if (!id) { toast('请填写 id'); return; }
      if (!command) { toast('请填写启动命令'); return; }
      var args = (argsInput.value || '').split('\n')
        .map(function (s) { return s.trim(); })
        .filter(function (s) { return s.length; });
      var env = {};
      (envInput.value || '').split('\n').forEach(function (line) {
        var t = line.trim();
        if (!t) return;
        var i = t.indexOf('=');
        if (i <= 0) return;
        env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
      });
      var server = {
        id: id,
        name: (nameInput.value || '').trim() || id,
        command: command,
        args: args,
        cwd: (cwdInput.value || '').trim() || null,
        env: env,
        enabled: enabledInput.checked
      };
      try {
        var next = settingsCopy();
        next.mcp_servers = next.mcp_servers.filter(function (s) { return s.id !== id && s.id !== originalId; });
        next.mcp_servers.push(server);
        await save(next);
        if (originalId && originalId !== id) delete state.mcpTools[originalId];
        close();
        if (onSaved) onSaved();
        toast(isEdit ? '已更新 MCP server' : '已添加 MCP server');
      } catch (e) {
        toast('保存 MCP server 失败：' + e);
      }
    }

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    idInput.focus();
  }

  function render() {
    var root = document.getElementById('agent-root');
    if (!root) return;
    clear(root);
    if (state.loading) {
      root.appendChild(el('div', { class: 'agent-empty' }, '加载中...'));
      return;
    }
    if (!state.settings) {
      root.appendChild(el('div', { class: 'agent-empty' }, '智能体权限设置不可用'));
      return;
    }
    renderPolicy(root);
    renderTrustedDirs(root);
    renderTrustRules(root);
    renderSkillDirs(root);
    renderMcpServers(root);
  }

  function init() {
    if (!document.getElementById('agent-root')) return;
    load();
  }

  global.SettingsAgent = { init: init };
})(window);

