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
    mcpTools: {}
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
          el('div', { class: 'setting-description' }, '智能体只允许在这些目录及应用数据目录内读写/执行 cwd。')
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

  async function refreshSkills() {
    try {
      var api = SettingsTauri.getApi();
      state.skills = await api.invoke('agent_scan_skills');
      render();
      toast('已刷新 Skill 列表');
    } catch (e) {
      toast('刷新 Skill 失败：' + e);
    }
  }

  function renderSkillDirs(root) {
    var list = el('div', { class: 'agent-list' });
    (state.settings.skill_dirs || []).forEach(function (dir) {
      list.appendChild(el('div', { class: 'agent-list-row' },
        el('code', null, dir),
        el('button', {
          class: 'agent-mini-btn danger',
          onclick: async function () {
            var next = settingsCopy();
            next.skill_dirs = next.skill_dirs.filter(function (x) { return x !== dir; });
            await save(next);
            await refreshSkills();
          }
        }, '移除')
      ));
    });
    if (!list.children.length) list.appendChild(el('div', { class: 'agent-empty' }, '暂无 Skill 目录'));

    var skillList = el('div', { class: 'agent-list compact' });
    (state.skills || []).slice(0, 80).forEach(function (skill) {
      skillList.appendChild(el('div', { class: 'agent-list-row trust' },
        el('div', { class: 'agent-rule-text' },
          el('strong', null, skill.name || 'Skill'),
          el('code', null, skill.path || ''),
          skill.description ? el('small', null, skill.description) : null
        )
      ));
    });
    if (!skillList.children.length) skillList.appendChild(el('div', { class: 'agent-empty' }, '点击“刷新”扫描 SKILL.md'));

    root.appendChild(el('div', { class: 'agent-panel' },
      el('div', { class: 'agent-panel-head' },
        el('div', null,
          el('div', { class: 'setting-label' }, 'Skills'),
          el('div', { class: 'setting-description' }, '扫描 Cursor / Claude 风格的 SKILL.md，Chat 会按问题自动注入匹配内容。')
        ),
        el('div', { class: 'ai-panel-actions' },
          el('button', { class: 'setting-path-btn', onclick: addSkillDir }, '添加目录'),
          el('button', { class: 'setting-path-btn', onclick: refreshSkills }, '刷新')
        )
      ),
      list,
      el('div', { class: 'agent-subtitle' }, '已发现 Skill'),
      skillList
    ));
  }

  async function addSkillDir() {
    try {
      var api = SettingsTauri.getApi();
      var picked = await api.dialogOpen({ directory: true, multiple: false });
      if (!picked) return;
      var dir = Array.isArray(picked) ? picked[0] : picked;
      var next = settingsCopy();
      if (next.skill_dirs.indexOf(dir) === -1) next.skill_dirs.push(dir);
      await save(next);
      await refreshSkills();
    } catch (e) {
      toast('添加 Skill 目录失败：' + e);
    }
  }

  function renderMcpServers(root) {
    var servers = state.settings.mcp_servers || [];
    var list = el('div', { class: 'agent-list' });
    servers.forEach(function (server) {
      var tools = state.mcpTools[server.id] || [];
      list.appendChild(el('div', { class: 'agent-list-row trust' },
        el('div', { class: 'agent-rule-text' },
          el('strong', null, (server.enabled === false ? '已禁用 · ' : '') + (server.name || server.id)),
          el('code', null, [server.command].concat(server.args || []).join(' ')),
          server.cwd ? el('small', null, 'cwd: ' + server.cwd) : null,
          tools.length ? el('small', null, 'tools: ' + tools.map(function (t) { return t.name; }).join(', ')) : null
        ),
        el('div', { class: 'agent-row-actions' },
          el('button', { class: 'agent-mini-btn', onclick: function () { refreshMcpTools(server.id); } }, 'tools'),
          el('button', { class: 'agent-mini-btn', onclick: async function () { toggleMcpServer(server.id); } }, server.enabled === false ? '启用' : '禁用'),
          el('button', { class: 'agent-mini-btn danger', onclick: async function () { removeMcpServer(server.id); } }, '移除')
        )
      ));
    });
    if (!list.children.length) list.appendChild(el('div', { class: 'agent-empty' }, '暂无 MCP server'));

    root.appendChild(el('div', { class: 'agent-panel' },
      el('div', { class: 'agent-panel-head' },
        el('div', null,
          el('div', { class: 'setting-label' }, 'MCP Servers'),
          el('div', { class: 'setting-description' }, '配置 stdio MCP server。Chat 可通过 mcp_call 请求工具，仍走统一审批。')
        ),
        el('button', { class: 'setting-path-btn', onclick: addMcpServer }, '添加 Server')
      ),
      list
    ));
  }

  async function addMcpServer() {
    var id = prompt('MCP server id（如 filesystem）');
    if (!id) return;
    var name = prompt('显示名称', id) || id;
    var command = prompt('启动命令（只填可执行程序，如 npx / node / python）');
    if (!command) return;
    var argsRaw = prompt('参数 JSON 数组，例如 [\"-y\",\"@modelcontextprotocol/server-filesystem\",\"/tmp\"]', '[]') || '[]';
    var cwd = prompt('cwd（可空）', '') || null;
    var args;
    try {
      args = JSON.parse(argsRaw);
      if (!Array.isArray(args)) throw new Error('args must be array');
    } catch (e) {
      toast('参数必须是 JSON 数组');
      return;
    }
    var next = settingsCopy();
    next.mcp_servers = next.mcp_servers.filter(function (s) { return s.id !== id; });
    next.mcp_servers.push({ id: id, name: name, command: command, args: args.map(String), cwd: cwd, env: {}, enabled: true });
    await save(next);
    toast('已保存 MCP server');
  }

  async function toggleMcpServer(id) {
    var next = settingsCopy();
    next.mcp_servers.forEach(function (s) {
      if (s.id === id) s.enabled = s.enabled === false;
    });
    await save(next);
  }

  async function removeMcpServer(id) {
    var next = settingsCopy();
    next.mcp_servers = next.mcp_servers.filter(function (s) { return s.id !== id; });
    delete state.mcpTools[id];
    await save(next);
    toast('已移除 MCP server');
  }

  async function refreshMcpTools(id) {
    try {
      var api = SettingsTauri.getApi();
      state.mcpTools[id] = await api.invoke('agent_mcp_list_tools', { serverId: id });
      render();
      toast('已刷新 MCP tools');
    } catch (e) {
      toast('刷新 MCP tools 失败：' + e);
    }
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

