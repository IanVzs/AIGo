/**
 * 数据存储目录：读取当前目录、统计信息、选择新目录、迁移弹窗。
 *
 * 暴露给 HTML onclick 的全局函数：
 *   - selectDataDirectory()
 *   - confirmMigrate(newDir, btn)
 *   - confirmNoMigrate(newDir, btn)
 *
 * 初始化入口：SettingsDataDirectory.init()
 */
(function (global) {
  'use strict';

  var currentDataDir = '';

  function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    var k = 1024;
    var sizes = ['B', 'KB', 'MB', 'GB'];
    var i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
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

  async function selectDataDirectory() {
    try {
      var dialogOpen = SettingsTauri.getApi().dialogOpen;
      var selected = await dialogOpen({
        directory: true,
        multiple: false,
        defaultPath: currentDataDir
      });

      if (selected && selected !== currentDataDir) {
        showMigrateModal(selected);
      }
    } catch (error) {
      console.error('选择目录失败:', error);
    }
  }

  function showMigrateModal(newDir) {
    var modal = document.createElement('div');
    modal.className = 'migrate-modal';
    modal.innerHTML =
      '<div class="migrate-modal-content">' +
        '<div class="migrate-modal-title">迁移配置文件</div>' +
        '<div class="migrate-modal-text">' +
          '您选择了新的存储目录：<br>' +
          '<strong>' + newDir + '</strong><br><br>' +
          '是否将现有配置文件迁移到新目录？<br>' +
          '<span style="color: var(--text-muted); font-size: 12px;">' +
          '（SQL 历史、字段配置、数据库连接、AI 模型配置与指标日志将一同迁移）' +
          '</span>' +
        '</div>' +
        '<div class="migrate-modal-buttons">' +
          '<button class="migrate-modal-btn migrate-modal-btn-cancel" onclick="this.closest(\'.migrate-modal\').remove()">' +
            '取消' +
          '</button>' +
          '<button class="migrate-modal-btn migrate-modal-btn-confirm" onclick="confirmMigrate(\'' + newDir + '\', this)">' +
            '迁移并保存' +
          '</button>' +
          '<button class="migrate-modal-btn migrate-modal-btn-confirm" style="background: var(--bg-tertiary); color: var(--text-primary);" onclick="confirmNoMigrate(\'' + newDir + '\', this)">' +
            '不迁移，仅更改目录' +
          '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);

    modal.addEventListener('click', function (e) {
      if (e.target === modal) {
        modal.remove();
      }
    });
  }

  async function confirmMigrate(newDir, btn) {
    btn.disabled = true;
    btn.textContent = '迁移中...';

    try {
      var invoke = SettingsTauri.getApi().invoke;
      var oldDir = currentDataDir;

      var migratedCount = await invoke('migrate_data_files', {
        oldDir: oldDir,
        newDir: newDir
      });

      await invoke('set_data_directory', { newDir: newDir });

      currentDataDir = newDir;
      document.getElementById('data-directory-input').value = newDir;
      await loadDataStats();

      if (global.SettingsAI && typeof global.SettingsAI.refresh === 'function') {
        global.SettingsAI.refresh();
      }

      btn.closest('.migrate-modal').remove();
      alert('迁移完成！已迁移 ' + migratedCount + ' 个配置文件到新目录。');
    } catch (error) {
      console.error('迁移失败:', error);
      btn.disabled = false;
      btn.textContent = '迁移并保存';
      alert('迁移失败: ' + error);
    }
  }

  async function confirmNoMigrate(newDir, btn) {
    btn.disabled = true;

    try {
      var invoke = SettingsTauri.getApi().invoke;
      await invoke('set_data_directory', { newDir: newDir });

      currentDataDir = newDir;
      document.getElementById('data-directory-input').value = newDir;
      await loadDataStats();

      if (global.SettingsAI && typeof global.SettingsAI.refresh === 'function') {
        global.SettingsAI.refresh();
      }

      btn.closest('.migrate-modal').remove();
    } catch (error) {
      console.error('设置目录失败:', error);
      btn.disabled = false;
      alert('设置目录失败: ' + error);
    }
  }

  global.selectDataDirectory = selectDataDirectory;
  global.confirmMigrate = confirmMigrate;
  global.confirmNoMigrate = confirmNoMigrate;

  global.SettingsDataDirectory = {
    init: loadDataDirectory
  };
})(window);
