class JsonFormatterTool extends BaseTool {
  constructor() {
    super({
      id: 'json-formatter',
      title: 'JSON格式化',
      description: '格式化、压缩和验证JSON数据',
      category: '数据处理',
      icon: '📋',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }

  renderUI() {
    return `
      <style>
        .json-container {
          display: flex;
          flex-direction: column;
          gap: 8px;
          flex: 1 1 auto;
          min-height: 0;
          height: 100%;
        }

        .json-section {
          display: flex;
          flex-direction: column;
          flex: 1 1 auto;
          min-height: 0;
          background: var(--bg-tertiary);
          border-radius: 6px;
          padding: 10px;
        }

        .section-title {
          font-size: 12px;
          font-weight: 600;
          color: var(--text-primary);
          margin-bottom: 6px;
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .json-toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 8px;
          flex-wrap: wrap;
        }

        .json-toolbar .options {
          margin-bottom: 0;
        }

        .search-controls,
        .tree-controls {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }

        .search-input,
        .level-input {
          height: 26px;
          padding: 4px 8px;
          font-size: 11px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          box-sizing: border-box;
        }

        .search-input {
          width: min(260px, 45vw);
        }

        .level-input {
          width: 58px;
        }

        .search-input:focus,
        .level-input:focus {
          outline: none;
          border-color: var(--accent-primary);
        }

        .search-count {
          min-width: 52px;
          font-size: 10px;
          color: var(--text-muted);
          text-align: center;
        }

        .json-workspace {
          display: grid;
          grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
          gap: 8px;
          flex: 1 1 auto;
          min-height: 0;
        }

        .editor-panel,
        .tree-panel {
          display: flex;
          flex-direction: column;
          min-width: 0;
          min-height: 0;
        }

        .panel-title {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 6px;
          font-size: 11px;
          color: var(--text-secondary);
        }

        .json-textarea {
          width: 100%;
          flex: 1 1 auto;
          min-height: 320px;
          padding: 8px;
          font-family: var(--font-mono);
          font-size: 11px;
          line-height: 1.5;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          resize: none;
          box-sizing: border-box;
        }

        .json-textarea:focus {
          outline: none;
          border-color: var(--accent-primary);
        }

        .json-textarea.error {
          border-color: var(--error-color);
        }

        .json-textarea.success {
          border-color: #27ae60;
        }

        .action-buttons {
          display: flex;
          gap: 6px;
          flex-wrap: wrap;
          margin-top: 8px;
        }

        .btn {
          padding: 5px 12px;
          font-size: 11px;
          font-weight: 500;
          border: none;
          border-radius: 4px;
          cursor: pointer;
          background: var(--accent-primary);
          color: white;
        }

        .btn:hover {
          background: var(--accent-secondary);
        }

        .btn-secondary {
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          color: var(--text-secondary);
        }

        .btn-secondary:hover {
          border-color: var(--accent-primary);
          color: var(--accent-primary);
        }

        .btn-small {
          padding: 4px 8px;
          font-size: 10px;
        }

        .json-tree {
          flex: 1 1 auto;
          min-height: 320px;
          overflow: auto;
          padding: 8px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          font-family: var(--font-mono);
          font-size: 11px;
          line-height: 1.55;
          box-sizing: border-box;
        }

        .json-tree-placeholder {
          height: 100%;
          display: flex;
          align-items: center;
          justify-content: center;
          color: var(--text-muted);
          text-align: center;
          font-family: var(--font-sans);
          font-size: 12px;
        }

        .json-tree-node {
          min-width: max-content;
        }

        .json-tree-line {
          display: flex;
          align-items: flex-start;
          gap: 4px;
          min-height: 19px;
          white-space: nowrap;
        }

        .json-tree-line:hover {
          background: color-mix(in srgb, var(--accent-primary) 9%, transparent);
        }

        .json-toggle {
          width: 16px;
          height: 16px;
          margin-top: 1px;
          padding: 0;
          border: 1px solid var(--border-color);
          border-radius: 3px;
          background: var(--bg-tertiary);
          color: var(--text-secondary);
          cursor: pointer;
          font-size: 10px;
          line-height: 14px;
          flex: 0 0 auto;
        }

        .json-toggle-placeholder {
          width: 16px;
          flex: 0 0 auto;
        }

        .json-key {
          color: var(--accent-primary);
        }

        .json-string {
          color: #22863a;
        }

        .json-number {
          color: #005cc5;
        }

        .json-boolean {
          color: #d73a49;
        }

        .json-null {
          color: var(--text-muted);
          font-style: italic;
        }

        .json-meta {
          color: var(--text-muted);
          font-family: var(--font-sans);
          font-size: 10px;
        }

        .json-children {
          margin-left: 20px;
        }

        .json-highlight {
          background: #ffe58f;
          color: #3d2b00;
          border-radius: 2px;
          padding: 0 1px;
        }

        .status-bar {
          margin-top: 8px;
          padding: 6px 8px;
          border-radius: 4px;
          font-size: 11px;
          display: none;
        }

        .status-bar.error {
          display: block;
          background: var(--error-bg);
          color: var(--error-color);
          border: 1px solid var(--error-color);
        }

        .status-bar.success {
          display: block;
          background: #d4edda;
          color: #155724;
          border: 1px solid #c3e6cb;
        }

        .options {
          display: flex;
          gap: 12px;
          margin-bottom: 8px;
          flex-wrap: wrap;
        }

        .option {
          display: flex;
          align-items: center;
          gap: 4px;
          font-size: 11px;
          color: var(--text-secondary);
        }

        .option input[type="checkbox"] {
          width: 12px;
          height: 12px;
          cursor: pointer;
        }

        .history-section {
          flex: 0 0 auto;
          background: var(--bg-tertiary);
          border-radius: 6px;
          padding: 8px 10px;
        }

        .history-toggle {
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 6px;
          margin-bottom: 0;
          font-size: 11px;
          font-weight: 500;
          color: var(--text-secondary);
        }

        .history-toggle:hover {
          color: var(--accent-primary);
        }

        .history-toggle::before {
          content: '▶';
          font-size: 8px;
          transition: transform 0.3s ease;
        }

        .history-toggle.expanded::before {
          transform: rotate(90deg);
        }

        .history-list {
          max-height: 82px;
          overflow-y: auto;
          border-radius: 4px;
          border: 1px solid var(--border-color);
          background: var(--bg-secondary);
          margin-top: 6px;
        }

        .history-item {
          padding: 6px 8px;
          border-bottom: 1px solid var(--border-color);
          cursor: pointer;
        }

        .history-item:hover {
          background: var(--bg-tertiary);
        }

        .history-item:last-child {
          border-bottom: none;
        }

        .history-item-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 2px;
        }

        .history-item-time {
          font-size: 10px;
          color: var(--text-muted);
        }

        .history-item-content {
          font-family: var(--font-mono);
          font-size: 10px;
          color: var(--text-secondary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .history-actions {
          display: flex;
          gap: 8px;
          margin-top: 6px;
        }

        .history-clear-btn {
          padding: 4px 10px;
          font-size: 10px;
          border: none;
          border-radius: 4px;
          cursor: pointer;
          background: var(--bg-secondary);
          color: var(--text-secondary);
          border: 1px solid var(--border-color);
        }

        .history-clear-btn:hover {
          background: var(--error-color);
          color: white;
          border-color: var(--error-color);
        }

        @media (max-width: 860px) {
          .json-workspace {
            grid-template-columns: 1fr;
          }

          .json-textarea,
          .json-tree {
            min-height: 260px;
          }

          .search-input {
            width: min(100%, 320px);
          }
        }
      </style>

      <div class="json-container">
        <div class="json-section">
          <div class="section-title">
            <span>📝</span>
            <span>JSON 编辑与浏览</span>
          </div>

          <div class="json-toolbar">
            <div class="options">
              <label class="option">
                <input type="checkbox" id="sortKeys" checked>
                <span>排序键名</span>
              </label>
              <label class="option">
                <input type="checkbox" id="compactMode">
                <span>紧凑模式</span>
              </label>
            </div>

            <div class="search-controls">
              <input class="search-input" id="jsonSearchInput" type="search" placeholder="搜索键名、值或原文">
              <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.prevSearch()">上一个</button>
              <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.nextSearch()">下一个</button>
              <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.clearSearch()">清除</button>
              <span class="search-count" id="jsonSearchCount">0/0</span>
            </div>
          </div>

          <div class="json-workspace">
            <div class="editor-panel">
              <div class="panel-title">
                <span>原始 JSON / 可编辑</span>
              </div>
              <textarea class="json-textarea" id="jsonInput" placeholder='{"name": "张三", "age": 25}'></textarea>
            </div>

            <div class="tree-panel">
              <div class="panel-title">
                <span>树形浏览 / 可折叠</span>
                <div class="tree-controls">
                  <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.renderTree()">刷新</button>
                  <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.collapseAll()">折叠全部</button>
                  <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.expandAll()">展开全部</button>
                  <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.showLevel(1)">1层</button>
                  <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.showLevel(2)">2层</button>
                  <input class="level-input" id="jsonLevelInput" type="number" min="1" max="20" value="3" title="展示层级">
                  <button class="btn btn-secondary btn-small" onclick="JsonFormatterTool.applyLevel()">应用</button>
                </div>
              </div>
              <div class="json-tree" id="jsonTree">
                <div class="json-tree-placeholder">输入或格式化有效 JSON 后，可在这里折叠、展开和搜索。</div>
              </div>
            </div>
          </div>

          <div class="action-buttons">
            <button class="btn" onclick="JsonFormatterTool.format()">格式化</button>
            <button class="btn btn-secondary" onclick="JsonFormatterTool.minify()">压缩</button>
            <button class="btn btn-secondary" onclick="JsonFormatterTool.validate()">验证</button>
            <button class="btn btn-secondary" onclick="JsonFormatterTool.copy()">复制</button>
            <button class="btn btn-secondary" onclick="JsonFormatterTool.clear()">清空</button>
          </div>

          <div class="status-bar" id="statusBar"></div>
        </div>

        <div class="history-section">
          <div class="history-toggle" onclick="JsonFormatterTool.toggleHistory()" id="historyToggle">
            历史记录
          </div>

          <div class="history-list" id="historyList" style="display: none;"></div>

          <div class="history-actions" style="display: none;" id="historyActions">
            <button class="history-clear-btn" onclick="JsonFormatterTool.clearHistory()">清空历史</button>
          </div>
        </div>
      </div>
    `;
  }

  static format() {
    const input = document.getElementById('jsonInput');
    const statusBar = document.getElementById('statusBar');
    const sortKeys = document.getElementById('sortKeys').checked;
    const compactMode = document.getElementById('compactMode').checked;

    input.classList.remove('error', 'success');
    JsonFormatterTool.hideStatus(statusBar);

    try {
      const json = JSON.parse(input.value);

      if (sortKeys) {
        const sorted = JsonFormatterTool.sortObjectKeys(json);
        input.value = JSON.stringify(sorted, null, compactMode ? 0 : 2);
      } else {
        input.value = JSON.stringify(json, null, compactMode ? 0 : 2);
      }

      input.classList.add('success');
      JsonFormatterTool.showStatus(statusBar, 'success', '✓ 格式化成功');

      JsonFormatterTool.saveToHistory(input.value);
      JsonFormatterTool.renderTree();
      JsonFormatterTool.updateSearch();
    } catch (e) {
      input.classList.add('error');
      JsonFormatterTool.showStatus(statusBar, 'error', `✗ 错误: ${e.message}`);
    }
  }

  static minify() {
    const input = document.getElementById('jsonInput');
    const statusBar = document.getElementById('statusBar');

    input.classList.remove('error', 'success');
    JsonFormatterTool.hideStatus(statusBar);

    try {
      const json = JSON.parse(input.value);
      input.value = JSON.stringify(json);

      input.classList.add('success');
      JsonFormatterTool.showStatus(statusBar, 'success', '✓ 压缩成功');

      JsonFormatterTool.saveToHistory(input.value);
      JsonFormatterTool.renderTree();
      JsonFormatterTool.updateSearch();
    } catch (e) {
      input.classList.add('error');
      JsonFormatterTool.showStatus(statusBar, 'error', `✗ 错误: ${e.message}`);
    }
  }

  static validate() {
    const input = document.getElementById('jsonInput');
    const statusBar = document.getElementById('statusBar');

    input.classList.remove('error', 'success');
    JsonFormatterTool.hideStatus(statusBar);

    try {
      const json = JSON.parse(input.value);
      const keys = JsonFormatterTool.countKeys(json);

      input.classList.add('success');
      JsonFormatterTool.showStatus(statusBar, 'success', `✓ 格式正确，${keys} 个键`);

      JsonFormatterTool.saveToHistory(input.value);
      JsonFormatterTool.renderTree();
      JsonFormatterTool.updateSearch();
    } catch (e) {
      input.classList.add('error');
      JsonFormatterTool.showStatus(statusBar, 'error', `✗ 错误: ${e.message}`);
    }
  }

  static copy() {
    const input = document.getElementById('jsonInput');
    const statusBar = document.getElementById('statusBar');

    navigator.clipboard.writeText(input.value).then(() => {
      JsonFormatterTool.showStatus(statusBar, 'success', '✓ 已复制');
      setTimeout(() => JsonFormatterTool.hideStatus(statusBar), 2000);
    }).catch(() => {
      JsonFormatterTool.showStatus(statusBar, 'error', '✗ 复制失败');
    });
  }

  static clear() {
    const input = document.getElementById('jsonInput');
    const statusBar = document.getElementById('statusBar');

    input.value = '';
    input.classList.remove('error', 'success');
    JsonFormatterTool.hideStatus(statusBar);
    JsonFormatterTool.collapsedPaths = new Set();
    JsonFormatterTool.searchMatches = [];
    JsonFormatterTool.searchIndex = -1;
    JsonFormatterTool.clearSearch();
    JsonFormatterTool.renderTree();
  }

  static showStatus(statusBar, type, message) {
    if (!statusBar) return;

    statusBar.style.display = '';
    statusBar.className = `status-bar ${type}`;
    statusBar.textContent = message;
  }

  static hideStatus(statusBar) {
    if (!statusBar) return;

    statusBar.className = 'status-bar';
    statusBar.textContent = '';
    statusBar.style.display = 'none';
  }

  static renderTree() {
    const input = document.getElementById('jsonInput');
    const tree = document.getElementById('jsonTree');
    if (!input || !tree) return;

    const raw = input.value.trim();
    if (!raw) {
      tree.innerHTML = '<div class="json-tree-placeholder">输入或格式化有效 JSON 后，可在这里折叠、展开和搜索。</div>';
      return;
    }

    try {
      const json = JSON.parse(raw);
      tree.innerHTML = JsonFormatterTool.renderNode(json, 'root', '$', 0, true);
    } catch (e) {
      tree.innerHTML = `<div class="json-tree-placeholder">JSON 解析失败：${JsonFormatterTool.escapeHtml(e.message)}</div>`;
    }
  }

  static renderNode(value, key, path, depth, isRoot) {
    const type = JsonFormatterTool.getValueType(value);
    const query = JsonFormatterTool.getSearchQuery();
    const keyHtml = isRoot ? '<span class="json-meta">root</span>' : JsonFormatterTool.renderKey(key, query);

    if (type !== 'object' && type !== 'array') {
      return `
        <div class="json-tree-node">
          <div class="json-tree-line">
            <span class="json-toggle-placeholder"></span>
            ${keyHtml}${JsonFormatterTool.renderPrimitive(value, type, query)}
          </div>
        </div>
      `;
    }

    const entries = type === 'array'
      ? value.map((item, index) => [index, item])
      : Object.keys(value).map(childKey => [childKey, value[childKey]]);
    const isEmpty = entries.length === 0;
    const hasSearchMatch = query && JsonFormatterTool.nodeContainsSearch(value, key, query);
    const isCollapsed = !isRoot && JsonFormatterTool.collapsedPaths.has(path) && !hasSearchMatch;
    const openToken = type === 'array' ? '[' : '{';
    const closeToken = type === 'array' ? ']' : '}';
    const countText = type === 'array' ? `${entries.length} 项` : `${entries.length} 个键`;
    const pathAttr = JsonFormatterTool.escapeAttr(path);

    if (isEmpty) {
      return `
        <div class="json-tree-node">
          <div class="json-tree-line">
            <span class="json-toggle-placeholder"></span>
            ${keyHtml}<span>${openToken}${closeToken}</span>
            <span class="json-meta">${countText}</span>
          </div>
        </div>
      `;
    }

    if (isCollapsed) {
      return `
        <div class="json-tree-node">
          <div class="json-tree-line">
            <button class="json-toggle" onclick="JsonFormatterTool.toggleNode(event, '${pathAttr}')">+</button>
            ${keyHtml}<span>${openToken} ... ${closeToken}</span>
            <span class="json-meta">${countText}</span>
          </div>
        </div>
      `;
    }

    const children = entries.map(([childKey, childValue]) => {
      const childPath = JsonFormatterTool.joinPath(path, childKey);
      return JsonFormatterTool.renderNode(childValue, childKey, childPath, depth + 1, false);
    }).join('');

    return `
      <div class="json-tree-node">
        <div class="json-tree-line">
          <button class="json-toggle" onclick="JsonFormatterTool.toggleNode(event, '${pathAttr}')">−</button>
          ${keyHtml}<span>${openToken}</span>
          <span class="json-meta">${countText}</span>
        </div>
        <div class="json-children">${children}</div>
        <div class="json-tree-line">
          <span class="json-toggle-placeholder"></span>
          <span>${closeToken}</span>
        </div>
      </div>
    `;
  }

  static renderKey(key, query) {
    const text = typeof key === 'number' ? `[${key}]: ` : `${JSON.stringify(String(key))}: `;
    return `<span class="json-key">${JsonFormatterTool.highlight(text, query)}</span>`;
  }

  static renderPrimitive(value, type, query) {
    if (type === 'string') {
      return `<span class="json-string">${JsonFormatterTool.highlight(JSON.stringify(value), query)}</span>`;
    }

    if (type === 'number') {
      return `<span class="json-number">${JsonFormatterTool.highlight(String(value), query)}</span>`;
    }

    if (type === 'boolean') {
      return `<span class="json-boolean">${JsonFormatterTool.highlight(String(value), query)}</span>`;
    }

    return `<span class="json-null">${JsonFormatterTool.highlight(String(value), query)}</span>`;
  }

  static toggleNode(event, path) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }

    if (JsonFormatterTool.collapsedPaths.has(path)) {
      JsonFormatterTool.collapsedPaths.delete(path);
    } else {
      JsonFormatterTool.collapsedPaths.add(path);
    }

    JsonFormatterTool.renderTree();
  }

  static collapseAll() {
    const json = JsonFormatterTool.parseInputJson();
    if (json === null) return;

    const paths = [];
    JsonFormatterTool.collectContainerPaths(json, '$', 0, paths);
    JsonFormatterTool.collapsedPaths = new Set(paths.filter(item => item.path !== '$').map(item => item.path));
    JsonFormatterTool.renderTree();
  }

  static expandAll() {
    JsonFormatterTool.collapsedPaths = new Set();
    JsonFormatterTool.renderTree();
  }

  static showLevel(level) {
    const json = JsonFormatterTool.parseInputJson();
    if (json === null) return;

    const normalizedLevel = Math.max(1, Math.min(20, parseInt(level, 10) || 1));
    const levelInput = document.getElementById('jsonLevelInput');
    if (levelInput) levelInput.value = normalizedLevel;

    const paths = [];
    JsonFormatterTool.collectContainerPaths(json, '$', 0, paths);
    JsonFormatterTool.collapsedPaths = new Set(
      paths
        .filter(item => item.path !== '$' && item.depth >= normalizedLevel)
        .map(item => item.path)
    );
    JsonFormatterTool.renderTree();
  }

  static applyLevel() {
    const levelInput = document.getElementById('jsonLevelInput');
    JsonFormatterTool.showLevel(levelInput ? levelInput.value : 1);
  }

  static collectContainerPaths(value, path, depth, paths) {
    if (typeof value !== 'object' || value === null) return;

    paths.push({ path, depth });

    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        JsonFormatterTool.collectContainerPaths(item, JsonFormatterTool.joinPath(path, index), depth + 1, paths);
      });
      return;
    }

    Object.keys(value).forEach(key => {
      JsonFormatterTool.collectContainerPaths(value[key], JsonFormatterTool.joinPath(path, key), depth + 1, paths);
    });
  }

  static parseInputJson() {
    const input = document.getElementById('jsonInput');
    const statusBar = document.getElementById('statusBar');
    if (!input || !input.value.trim()) return null;

    try {
      return JSON.parse(input.value);
    } catch (e) {
      if (statusBar) {
        JsonFormatterTool.showStatus(statusBar, 'error', `✗ 错误: ${e.message}`);
      }
      input.classList.add('error');
      return null;
    }
  }

  static scheduleRenderTree() {
    clearTimeout(JsonFormatterTool.renderTimer);
    JsonFormatterTool.renderTimer = setTimeout(() => {
      JsonFormatterTool.renderTree();
      JsonFormatterTool.updateSearch();
    }, 180);
  }

  static updateSearch() {
    const input = document.getElementById('jsonInput');
    const query = JsonFormatterTool.getSearchQuery();
    JsonFormatterTool.searchMatches = JsonFormatterTool.findTextMatches(input ? input.value : '', query);

    if (!query || JsonFormatterTool.searchMatches.length === 0) {
      JsonFormatterTool.searchIndex = -1;
    } else if (JsonFormatterTool.searchIndex >= JsonFormatterTool.searchMatches.length) {
      JsonFormatterTool.searchIndex = JsonFormatterTool.searchMatches.length - 1;
    }

    JsonFormatterTool.updateSearchCount();
  }

  static nextSearch() {
    JsonFormatterTool.navigateSearch(1);
  }

  static prevSearch() {
    JsonFormatterTool.navigateSearch(-1);
  }

  static navigateSearch(direction) {
    JsonFormatterTool.updateSearch();

    if (JsonFormatterTool.searchMatches.length === 0) {
      JsonFormatterTool.renderTree();
      return;
    }

    if (JsonFormatterTool.searchIndex === -1) {
      JsonFormatterTool.searchIndex = direction > 0 ? 0 : JsonFormatterTool.searchMatches.length - 1;
    } else {
      JsonFormatterTool.searchIndex = (
        JsonFormatterTool.searchIndex + direction + JsonFormatterTool.searchMatches.length
      ) % JsonFormatterTool.searchMatches.length;
    }

    JsonFormatterTool.selectCurrentSearchMatch();
    JsonFormatterTool.updateSearchCount();
    JsonFormatterTool.renderTree();
  }

  static selectCurrentSearchMatch() {
    const input = document.getElementById('jsonInput');
    const match = JsonFormatterTool.searchMatches[JsonFormatterTool.searchIndex];
    if (!input || !match) return;

    input.focus();
    input.setSelectionRange(match.index, match.index + match.length);
  }

  static clearSearch() {
    const searchInput = document.getElementById('jsonSearchInput');
    if (searchInput) searchInput.value = '';

    JsonFormatterTool.searchMatches = [];
    JsonFormatterTool.searchIndex = -1;
    JsonFormatterTool.updateSearchCount();
    JsonFormatterTool.renderTree();
  }

  static updateSearchCount() {
    const countEl = document.getElementById('jsonSearchCount');
    if (!countEl) return;

    const total = JsonFormatterTool.searchMatches.length;
    const current = JsonFormatterTool.searchIndex >= 0 ? JsonFormatterTool.searchIndex + 1 : 0;
    countEl.textContent = `${current}/${total}`;
  }

  static findTextMatches(text, query) {
    if (!query) return [];

    const matches = [];
    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    let index = 0;

    while (index <= lowerText.length) {
      const foundIndex = lowerText.indexOf(lowerQuery, index);
      if (foundIndex === -1) break;
      matches.push({ index: foundIndex, length: query.length });
      index = foundIndex + Math.max(query.length, 1);
    }

    return matches;
  }

  static getSearchQuery() {
    const searchInput = document.getElementById('jsonSearchInput');
    return searchInput ? searchInput.value.trim() : '';
  }

  static nodeContainsSearch(value, key, query) {
    if (!query) return false;

    const lowerQuery = query.toLowerCase();
    if (String(key).toLowerCase().includes(lowerQuery)) return true;

    if (typeof value !== 'object' || value === null) {
      return String(value).toLowerCase().includes(lowerQuery);
    }

    if (Array.isArray(value)) {
      return value.some((item, index) => JsonFormatterTool.nodeContainsSearch(item, index, query));
    }

    return Object.keys(value).some(childKey => {
      return JsonFormatterTool.nodeContainsSearch(value[childKey], childKey, query);
    });
  }

  static highlight(text, query) {
    if (!query) return JsonFormatterTool.escapeHtml(text);

    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    let cursor = 0;
    let html = '';

    while (cursor < text.length) {
      const index = lowerText.indexOf(lowerQuery, cursor);
      if (index === -1) {
        html += JsonFormatterTool.escapeHtml(text.slice(cursor));
        break;
      }

      html += JsonFormatterTool.escapeHtml(text.slice(cursor, index));
      html += `<span class="json-highlight">${JsonFormatterTool.escapeHtml(text.slice(index, index + query.length))}</span>`;
      cursor = index + query.length;
    }

    return html;
  }

  static joinPath(parentPath, key) {
    return `${parentPath}/${encodeURIComponent(String(key))}`;
  }

  static getValueType(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    return typeof value;
  }

  static escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  static escapeAttr(value) {
    return JsonFormatterTool.escapeHtml(value);
  }

  static sortObjectKeys(obj) {
    if (typeof obj !== 'object' || obj === null) {
      return obj;
    }

    if (Array.isArray(obj)) {
      return obj.map(item => JsonFormatterTool.sortObjectKeys(item));
    }

    const sorted = {};
    Object.keys(obj).sort().forEach(key => {
      sorted[key] = JsonFormatterTool.sortObjectKeys(obj[key]);
    });

    return sorted;
  }

  static countKeys(obj) {
    let count = 0;

    if (typeof obj === 'object' && obj !== null) {
      if (Array.isArray(obj)) {
        obj.forEach(item => {
          count += JsonFormatterTool.countKeys(item);
        });
      } else {
        count += Object.keys(obj).length;
        Object.values(obj).forEach(value => {
          count += JsonFormatterTool.countKeys(value);
        });
      }
    }

    return count;
  }

  static saveToHistory(jsonData) {
    try {
      JSON.parse(jsonData);

      const history = JsonFormatterTool.getHistory();

      const historyItem = {
        id: Date.now(),
        timestamp: new Date().toLocaleString(),
        data: jsonData
      };

      history.unshift(historyItem);

      if (history.length > 10) {
        history.splice(10);
      }

      localStorage.setItem('jsonFormatterHistory', JSON.stringify(history));

      JsonFormatterTool.updateHistoryUI();
    } catch (e) {
      console.log('Invalid JSON, not saving to history:', e);
    }
  }

  static getHistory() {
    try {
      const history = localStorage.getItem('jsonFormatterHistory');
      return history ? JSON.parse(history) : [];
    } catch (e) {
      console.log('Error getting history:', e);
      return [];
    }
  }

  static updateHistoryUI() {
    const historyList = document.getElementById('historyList');
    if (!historyList) return;

    const history = JsonFormatterTool.getHistory();
    historyList.innerHTML = '';

    if (history.length === 0) {
      const emptyItem = document.createElement('div');
      emptyItem.className = 'history-item';
      emptyItem.style.textAlign = 'center';
      emptyItem.style.color = 'var(--text-muted)';
      emptyItem.style.cursor = 'default';
      emptyItem.textContent = '暂无历史记录';
      historyList.appendChild(emptyItem);
      return;
    }

    history.forEach(item => {
      const historyItem = document.createElement('div');
      historyItem.className = 'history-item';
      historyItem.onclick = () => JsonFormatterTool.loadFromHistory(item.data);

      const header = document.createElement('div');
      header.className = 'history-item-header';

      const time = document.createElement('span');
      time.className = 'history-item-time';
      time.textContent = item.timestamp;

      header.appendChild(time);

      const content = document.createElement('div');
      content.className = 'history-item-content';
      content.textContent = item.data.substring(0, 100) + (item.data.length > 100 ? '...' : '');

      historyItem.appendChild(header);
      historyItem.appendChild(content);
      historyList.appendChild(historyItem);
    });
  }

  static loadFromHistory(jsonData) {
    const input = document.getElementById('jsonInput');
    input.value = jsonData;
    input.classList.remove('error', 'success');
    const statusBar = document.getElementById('statusBar');
    JsonFormatterTool.hideStatus(statusBar);
    JsonFormatterTool.collapsedPaths = new Set();
    JsonFormatterTool.renderTree();
    JsonFormatterTool.updateSearch();
  }

  static toggleHistory() {
    const toggle = document.getElementById('historyToggle');
    const historyList = document.getElementById('historyList');
    const historyActions = document.getElementById('historyActions');

    if (historyList.style.display === 'none') {
      toggle.classList.add('expanded');
      toggle.textContent = '隐藏历史记录';
      historyList.style.display = 'block';
      historyActions.style.display = 'flex';
      JsonFormatterTool.updateHistoryUI();
    } else {
      toggle.classList.remove('expanded');
      toggle.textContent = '显示历史记录';
      historyList.style.display = 'none';
      historyActions.style.display = 'none';
    }
  }

  static clearHistory() {
    if (confirm('确定要清空所有历史记录吗？')) {
      localStorage.removeItem('jsonFormatterHistory');
      JsonFormatterTool.updateHistoryUI();
    }
  }

  init() {
    const input = document.getElementById('jsonInput');
    const searchInput = document.getElementById('jsonSearchInput');

    if (input) {
      input.addEventListener('input', () => JsonFormatterTool.scheduleRenderTree());
    }

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        JsonFormatterTool.searchIndex = -1;
        JsonFormatterTool.updateSearch();
        JsonFormatterTool.renderTree();
      });
      searchInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          JsonFormatterTool.navigateSearch(event.shiftKey ? -1 : 1);
        }
      });
    }

    JsonFormatterTool.updateHistoryUI();
    JsonFormatterTool.renderTree();
    JsonFormatterTool.updateSearch();
  }
}

JsonFormatterTool.collapsedPaths = new Set();
JsonFormatterTool.searchMatches = [];
JsonFormatterTool.searchIndex = -1;
JsonFormatterTool.renderTimer = null;

ToolsRegistry.register(new JsonFormatterTool());
