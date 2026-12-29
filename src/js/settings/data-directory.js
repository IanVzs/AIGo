/**
 * 数据存储目录：三步流程 —— 选目录 → 安全性校验 → 迁移预览 → 执行。
 *
 * 与 py-muti-scrcpy (Python) 的 automation/storage.py 保持算法一致：
 *   [层 1] 目标黑名单：check_data_dir_safety 拦系统根 / 用户 home /
 *          XDG 顶层 / 开发目录
 *   [层 2] 源与目标嵌套：preview_data_migration 的 nesting_error
 *   [层 3] 源==目标：后端 migrate_data_files 直接 noop
 *   [层 4] 分类识别：默认只搬 known (.json/.jsonl)，勾选后一并搬 unknown
 *
 * 全局函数：selectDataDirectory()（HTML 里被 onclick 引用）
 * 初始化入口：SettingsDataDirectory.init()
 */
(function (global) {
  'use strict';

  var currentDataDir = '';

  function formatBytes(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    var k = 1024;
    var sizes = ['B', 'KB', 'MB', 'GB'];
    var i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  function escapeHtml(s) {
    if (s === null || s === undefined) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function loadDataStats() {
    try {
      var invoke = SettingsTauri.getApi().invoke;
      var info = await invoke('get_data_files_info');
      var historyCount = info.historyCount || 0;
      var fieldsCount = info.fieldsCount || 0;
      var dbConnectionsCount = info.dbConnectionsCount || 0;
      var llmCount = info.llmCount || 0;
      var totalSize = formatBytes(info.totalSize || 0);

      document.getElementById('data-stats').innerHTML =
        '<span class="setting-stats-item">SQL 历史: ' + historyCount + ' 个文件</span>' +
        '<span class="setting-stats-item">字段配置: ' + fieldsCount + ' 个文件</span>' +
        '<span class="setting-stats-item">数据库连接配置: ' + dbConnectionsCount + ' 个文件</span>' +
        '<span class="setting-stats-item">AI 配置/指标: ' + llmCount + ' 个文件</span>' +
        '<span class="setting-stats-item">总大小: ' + totalSize + '</span>';
    } catch (error) {
      console.error('加载存储统计失败:', error);
      document.getElementById('data-stats').innerHTML =
        '<span class="setting-stats-item" style="color: var(--text-danger);">加载失败</span>';
    }
  }

  async function loadDataDirectory() {
    try {
      var invoke = SettingsTauri.getApi().invoke;
      var dir = await invoke('get_data_directory');
      currentDataDir = dir;
      document.getElementById('data-directory-input').value = dir;
      await loadDataStats();
    } catch (error) {
      console.error('加载数据目录失败:', error);
    }
  }

  /**
   * 选目录主入口：三步走。
   */
  async function selectDataDirectory() {
    var api;
    try {
      api = SettingsTauri.getApi();
      var selected = await api.dialogOpen({
        directory: true,
        multiple: false,
        defaultPath: currentDataDir,
      });
      if (!selected || selected === currentDataDir) return;

      // 层 1：目标安全性校验
      var safety = await api.invoke('check_data_dir_safety', { path: selected });
      if (safety.level === 'forbidden') {
        await showAlertModal('无法作为数据目录', safety.message, 'error');
        return;
      }
      if (safety.level === 'risky') {
        var ok = await showConfirmModal(
          '目录里已有其他内容',
          safety.message + '\n\n你确定要把它当 aigo 的数据目录吗？（原有文件不会被删除）',
        );
        if (!ok) return;
      }

      // 层 2 & 4：跑一次只读预览
      var preview = await api.invoke('preview_data_migration', {
        oldDir: currentDataDir,
        newDir: selected,
      });
      if (preview.nesting_error) {
        await showAlertModal('无法迁移', preview.nesting_error, 'error');
        return;
      }

      showPreviewModal(preview);
    } catch (error) {
      console.error('选择目录失败:', error);
      await showAlertModal('出错', String(error), 'error');
    }
  }

  /**
   * 迁移预览 modal —— 展示要迁的 / 不认识的，让用户明确点【迁移】。
   */
  function showPreviewModal(preview) {
    var known = preview.known || [];
    var unknown = preview.unknown || [];
    var hidden = preview.hidden || [];
    var totalKnown = preview.known_total_size || 0;
    var totalUnknown = preview.unknown_total_size || 0;

    // 汇总
    var summaryHtml =
      '<div><strong>源目录：</strong><code>' + escapeHtml(preview.old_dir) + '</code></div>' +
      '<div><strong>目标目录：</strong><code>' + escapeHtml(preview.new_dir) + '</code></div>' +
      '<div style="margin-top:8px;">' +
        '<strong>aigo 认识的：</strong>' + known.length + ' 项，约 ' + formatBytes(totalKnown) +
      '</div>';
    if (unknown.length > 0) {
      summaryHtml +=
        '<div class="risky"><strong>不认识的：</strong>' + unknown.length +
        ' 项，约 ' + formatBytes(totalUnknown) + '</div>';
    } else {
      summaryHtml += '<div><strong>不认识的：</strong>无</div>';
    }
    if (hidden.length > 0) {
      summaryHtml +=
        '<div style="opacity:0.7;"><strong>隐藏项：</strong>' + hidden.length +
        ' 项（迁移一律跳过）</div>';
    }

    // 详情列表
    var detailHtml = '';
    if (known.length > 0) {
      detailHtml += '<div class="migrate-modal-section-title">要迁的东西</div>';
      known.forEach(function (item) {
        detailHtml +=
          '<div class="migrate-modal-item-known">' +
          '  [' + escapeHtml(item.kind) + '] ' + escapeHtml(item.name) +
          '  <span style="opacity:0.6;">(' + formatBytes(item.size) + ')</span>' +
          '</div>';
      });
    }
    if (unknown.length > 0) {
      detailHtml += '<div class="migrate-modal-section-title" style="margin-top:10px;">不认识的东西（默认不迁）</div>';
      unknown.forEach(function (item) {
        detailHtml +=
          '<div class="migrate-modal-item-unknown">' +
          '  [' + escapeHtml(item.kind) + '] ' + escapeHtml(item.name) +
          '  <span style="opacity:0.6;">(' + formatBytes(item.size) + ')</span>' +
          '</div>';
      });
    }
    if (hidden.length > 0) {
      detailHtml += '<div class="migrate-modal-section-title" style="margin-top:10px;">隐藏项（永不迁移，仅列出）</div>';
      hidden.forEach(function (item) {
        detailHtml +=
          '<div class="migrate-modal-item-hidden">' +
          '  [' + escapeHtml(item.kind) + '] ' + escapeHtml(item.name) +
          '  <span style="opacity:0.6;">(' + formatBytes(item.size) + ')</span>' +
          '</div>';
      });
    }
    if (!detailHtml) {
      detailHtml = '<div class="migrate-modal-empty">（源目录空，没有需要迁移的东西）</div>';
    }

    var canMigrate = known.length > 0 || unknown.length > 0;
    var unknownDisabled = unknown.length === 0 ? 'disabled' : '';
    var checkboxDisabledAttr = unknown.length === 0 ? 'data-disabled="true"' : '';

    var modal = document.createElement('div');
    modal.className = 'migrate-modal';
    modal.innerHTML =
      '<div class="migrate-modal-content migrate-modal-content-wide">' +
        '<div class="migrate-modal-title">确认迁移</div>' +
        '<div class="migrate-modal-summary">' + summaryHtml + '</div>' +
        '<div class="migrate-modal-detail">' + detailHtml + '</div>' +
        '<label class="migrate-modal-checkbox" ' + checkboxDisabledAttr + '>' +
          '<input type="checkbox" id="migrate-include-unknown" ' + unknownDisabled + '>' +
          '<span>把"不认识的东西"也一起迁（默认不勾——这些可能是你手工放进去的其他文件；unknown 里的子目录不会递归展开，只搬顶层文件）</span>' +
        '</label>' +
        '<div class="migrate-modal-buttons">' +
          '<button class="migrate-modal-btn migrate-modal-btn-cancel" data-action="cancel">取消</button>' +
          '<button class="migrate-modal-btn migrate-modal-btn-warning" data-action="switch-only">只切换目录不迁数据</button>' +
          '<button class="migrate-modal-btn migrate-modal-btn-confirm" data-action="migrate" ' +
            (canMigrate ? '' : 'disabled') + '>迁移数据 + 切换目录</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(modal);

    // 点背景不关（避免误触发销毁）——只走按钮
    modal.querySelector('[data-action="cancel"]').addEventListener('click', function () {
      modal.remove();
    });
    modal.querySelector('[data-action="switch-only"]').addEventListener('click', function () {
      doSwitchOnly(preview.new_dir, modal);
    });
    modal.querySelector('[data-action="migrate"]').addEventListener('click', function () {
      var includeUnknown = false;
      var chk = modal.querySelector('#migrate-include-unknown');
      if (chk && !chk.disabled) includeUnknown = chk.checked;
      doMigrate(preview.new_dir, includeUnknown, modal);
    });
  }

  async function doMigrate(newDir, includeUnknown, modal) {
    var btn = modal.querySelector('[data-action="migrate"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '迁移中...';
    }
    try {
      var invoke = SettingsTauri.getApi().invoke;
      var oldDir = currentDataDir;
      var migratedCount = await invoke('migrate_data_files', {
        oldDir: oldDir,
        newDir: newDir,
        migrateUnknown: includeUnknown,
      });
      await invoke('set_data_directory', { newDir: newDir });
      currentDataDir = newDir;
      document.getElementById('data-directory-input').value = newDir;
      await loadDataStats();
      if (global.SettingsAI && typeof global.SettingsAI.refresh === 'function') {
        global.SettingsAI.refresh();
      }
      modal.remove();
      await showAlertModal(
        '迁移完成',
        '已迁移 ' + migratedCount + ' 个文件到新目录：\n' + newDir,
        'info',
      );
    } catch (error) {
      console.error('迁移失败:', error);
      if (btn) {
        btn.disabled = false;
        btn.textContent = '迁移数据 + 切换目录';
      }
      await showAlertModal('迁移失败', String(error), 'error');
    }
  }

  async function doSwitchOnly(newDir, modal) {
    var btn = modal.querySelector('[data-action="switch-only"]');
    if (btn) btn.disabled = true;
    try {
      var invoke = SettingsTauri.getApi().invoke;
      await invoke('set_data_directory', { newDir: newDir });
      currentDataDir = newDir;
      document.getElementById('data-directory-input').value = newDir;
      await loadDataStats();
      if (global.SettingsAI && typeof global.SettingsAI.refresh === 'function') {
        global.SettingsAI.refresh();
      }
      modal.remove();
    } catch (error) {
      console.error('设置目录失败:', error);
      if (btn) btn.disabled = false;
      await showAlertModal('设置目录失败', String(error), 'error');
    }
  }

  /**
   * 通用 alert modal（返回 Promise，方便用 await）。
   */
  function showAlertModal(title, message, kind) {
    return new Promise(function (resolve) {
      var modal = document.createElement('div');
      modal.className = 'migrate-modal';
      var color = kind === 'error' ? 'var(--text-danger, #c00)' : 'var(--text-primary)';
      modal.innerHTML =
        '<div class="migrate-modal-content">' +
          '<div class="migrate-modal-title" style="color:' + color + ';">' + escapeHtml(title) + '</div>' +
          '<div class="migrate-modal-text" style="white-space:pre-wrap;">' + escapeHtml(message) + '</div>' +
          '<div class="migrate-modal-buttons">' +
            '<button class="migrate-modal-btn migrate-modal-btn-confirm" data-action="ok">确定</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(modal);
      modal.querySelector('[data-action="ok"]').addEventListener('click', function () {
        modal.remove();
        resolve();
      });
    });
  }

  /**
   * 通用 confirm modal（返回 Promise<boolean>）。
   * 默认焦点在"取消"，避免误按 Enter 触发破坏性操作。
   */
  function showConfirmModal(title, message) {
    return new Promise(function (resolve) {
      var modal = document.createElement('div');
      modal.className = 'migrate-modal';
      modal.innerHTML =
        '<div class="migrate-modal-content">' +
          '<div class="migrate-modal-title">' + escapeHtml(title) + '</div>' +
          '<div class="migrate-modal-text" style="white-space:pre-wrap;">' + escapeHtml(message) + '</div>' +
          '<div class="migrate-modal-buttons">' +
            '<button class="migrate-modal-btn migrate-modal-btn-cancel" data-action="cancel">取消</button>' +
            '<button class="migrate-modal-btn migrate-modal-btn-warning" data-action="ok">继续</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(modal);
      var cancelBtn = modal.querySelector('[data-action="cancel"]');
      cancelBtn.focus();
      cancelBtn.addEventListener('click', function () {
        modal.remove();
        resolve(false);
      });
      modal.querySelector('[data-action="ok"]').addEventListener('click', function () {
        modal.remove();
        resolve(true);
      });
    });
  }

  // ---------- 测试产物路径 ----------
  async function loadArtifactDir() {
    var input = document.getElementById('artifact-dir-input');
    if (!input) return;
    try {
      var cfg = await SettingsTauri.getApi().invoke('llm_test_get_config');
      input.value = cfg.artifact_dir || '';
    } catch (e) {
      console.error('加载测试产物路径失败:', e);
    }
  }

  async function selectArtifactDirectory() {
    var api;
    try {
      api = SettingsTauri.getApi();
      var selected = await api.dialogOpen({
        directory: true,
        multiple: false,
        defaultPath: currentDataDir,
      });
      if (!selected) return;
      var cfg = await api.invoke('llm_test_set_artifact_dir', { path: selected });
      document.getElementById('artifact-dir-input').value = cfg.artifact_dir || '';
      await showAlertModal('已设置', '测试产物将保存到：\n' + selected, 'success');
    } catch (e) {
      console.error('选择测试产物目录失败:', e);
      await showAlertModal('出错', String(e), 'error');
    }
  }

  async function resetArtifactDirectory() {
    try {
      var cfg = await SettingsTauri.getApi().invoke('llm_test_set_artifact_dir', { path: '' });
      document.getElementById('artifact-dir-input').value = '';
      await showAlertModal('已恢复默认', '测试产物将保存到数据目录下的 llm_test_artifacts', 'success');
    } catch (e) {
      await showAlertModal('出错', String(e), 'error');
    }
  }

  // ---------- 本地搜索索引路径 ----------
  async function loadSearchIndexDir() {
    var input = document.getElementById('search-index-dir-input');
    if (!input) return;
    try {
      var cfg = await SettingsTauri.getApi().invoke('local_search_get_config');
      input.value = cfg.index_dir || '';
    } catch (e) {
      console.error('加载本地搜索索引路径失败:', e);
    }
  }

  async function selectSearchIndexDirectory() {
    var api;
    try {
      api = SettingsTauri.getApi();
      var selected = await api.dialogOpen({
        directory: true,
        multiple: false,
        defaultPath: currentDataDir,
      });
      if (!selected) return;
      var cfg = await api.invoke('local_search_set_index_dir', { path: selected });
      document.getElementById('search-index-dir-input').value = cfg.index_dir || '';
      await showAlertModal('已设置', '本地搜索索引将保存到：\n' + selected + '\n\n若新目录里还没有索引，请到「本地搜索」页点击「扫描索引」。', 'success');
    } catch (e) {
      console.error('选择本地搜索索引目录失败:', e);
      await showAlertModal('出错', String(e), 'error');
    }
  }

  async function resetSearchIndexDirectory() {
    try {
      var cfg = await SettingsTauri.getApi().invoke('local_search_set_index_dir', { path: '' });
      document.getElementById('search-index-dir-input').value = '';
      await showAlertModal('已恢复默认', '本地搜索索引将保存到数据目录下的 local_search', 'success');
    } catch (e) {
      await showAlertModal('出错', String(e), 'error');
    }
  }

  global.selectDataDirectory = selectDataDirectory;
  global.selectArtifactDirectory = selectArtifactDirectory;
  global.resetArtifactDirectory = resetArtifactDirectory;
  global.selectSearchIndexDirectory = selectSearchIndexDirectory;
  global.resetSearchIndexDirectory = resetSearchIndexDirectory;

  global.SettingsDataDirectory = {
    init: function () {
      loadDataDirectory();
      loadArtifactDir();
      loadSearchIndexDir();
    },
  };
})(window);
