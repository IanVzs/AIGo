function ensureTauriCompat() {
  if (typeof window === 'undefined') return null;
  const tauri =
    window.__TAURI__ ||
    (window.parent && window.parent !== window ? window.parent.__TAURI__ : undefined);
  if (!tauri) return null;
  if (!window.__TAURI__) window.__TAURI__ = tauri;
  if (!window.__TAURI__.core) {
    if (tauri.core && typeof tauri.core.invoke === 'function') {
      window.__TAURI__.core = tauri.core;
    } else if (typeof tauri.invoke === 'function') {
      window.__TAURI__.core = { invoke: tauri.invoke.bind(tauri) };
    }
  }
  return window.__TAURI__;
}

function getTauriApi() {
  const tauri = ensureTauriCompat();
  if (!tauri || !tauri.core || typeof tauri.core.invoke !== 'function') return null;
  return { invoke: tauri.core.invoke.bind(tauri.core) };
}

function bytesToBase64(bytes) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('base64 编码失败'));
    reader.readAsDataURL(new Blob([bytes], { type: 'application/pdf' }));
  });
}


class PdfMergeTool extends BaseTool {
  constructor() {
    super({
      id: 'pdf-merge',
      title: 'PDF拼接',
      description: '合并多个PDF文件，支持拖拽排序',
      category: '文档处理',
      icon: '📄',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
    this.files = [];
    this._dragIndex = null;
  }

  renderUI() {
    return `
      <style>
        .pdf-merge-container { display: grid; gap: 12px; }
        .pdf-section {
          background: var(--bg-tertiary);
          border-radius: 6px;
          padding: 12px;
        }
        .section-title {
          font-size: 12px;
          font-weight: 600;
          color: var(--text-primary);
          margin-bottom: 8px;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .pdf-dropzone {
          border: 2px dashed var(--border-color);
          border-radius: 6px;
          padding: 24px 16px;
          text-align: center;
          cursor: pointer;
          background: var(--bg-secondary);
          transition: border-color 0.2s ease, background-color 0.2s ease;
        }
        .pdf-dropzone:hover,
        .pdf-dropzone.dragover {
          border-color: var(--accent-primary);
          background: rgba(52, 152, 219, 0.05);
        }
        .pdf-dropzone-text {
          font-size: 12px;
          color: var(--text-secondary);
        }
        .pdf-dropzone-hint {
          font-size: 10px;
          color: var(--text-secondary);
          margin-top: 4px;
          opacity: 0.7;
        }
        .pdf-list {
          list-style: none;
          padding: 0;
          margin: 0;
          display: grid;
          gap: 6px;
        }
        .pdf-item {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 10px;
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 4px;
          font-size: 11px;
          cursor: move;
        }
        .pdf-item.dragging { opacity: 0.4; }
        .pdf-item-order {
          width: 20px;
          height: 20px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--accent-primary);
          color: #fff;
          border-radius: 50%;
          font-size: 10px;
          font-weight: 600;
          flex-shrink: 0;
        }
        .pdf-item-info { flex: 1; min-width: 0; }
        .pdf-item-name {
          color: var(--text-primary);
          font-weight: 500;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .pdf-item-meta {
          color: var(--text-secondary);
          font-size: 10px;
          margin-top: 2px;
        }
        .pdf-item-remove {
          width: 20px;
          height: 20px;
          border: none;
          background: transparent;
          color: var(--text-secondary);
          cursor: pointer;
          border-radius: 3px;
          font-size: 14px;
          line-height: 1;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .pdf-item-remove:hover {
          background: rgba(231, 76, 60, 0.15);
          color: #e74c3c;
        }
        .pdf-empty {
          text-align: center;
          padding: 16px;
          font-size: 11px;
          color: var(--text-secondary);
          opacity: 0.6;
        }
        .action-buttons {
          display: flex;
          gap: 6px;
          flex-wrap: wrap;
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
        .btn:hover { background: var(--accent-secondary); }
        .btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .btn-secondary {
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          color: var(--text-secondary);
        }
        .btn-secondary:hover:not(:disabled) {
          border-color: var(--accent-primary);
          color: var(--accent-primary);
        }
        .status-box {
          font-size: 11px;
          color: var(--text-secondary);
          min-height: 18px;
          padding: 4px 0;
        }
        .status-box.error { color: #e74c3c; }
        .status-box.success { color: #27ae60; }
        .info-box {
          background: rgba(52, 152, 219, 0.1);
          border: 1px solid var(--accent-primary);
          border-radius: 4px;
          padding: 8px;
          font-size: 10px;
          color: var(--text-secondary);
          margin-top: 8px;
        }
      </style>

      <div class="pdf-merge-container">
        <div class="pdf-section">
          <div class="section-title">
            <span>📄</span>
            <span>PDF拼接工具</span>
          </div>
          <div class="pdf-dropzone" id="pdfDropzone">
            <div class="pdf-dropzone-text">点击选择，或拖拽 PDF 文件到此处</div>
            <div class="pdf-dropzone-hint">支持多选，拖动列表可调整顺序</div>
          </div>
          <input type="file" id="pdfInput" accept="application/pdf,.pdf" multiple style="display: none;">
        </div>

        <div class="pdf-section">
          <div class="section-title">
            <span>📋</span>
            <span>文件列表（<span id="pdfCount">0</span>）</span>
          </div>
          <ul class="pdf-list" id="pdfList"></ul>
        </div>

        <div class="action-buttons">
          <button class="btn" id="pdfMergeBtn" disabled>开始合并</button>
          <button class="btn btn-secondary" id="pdfClearBtn">清空</button>
        </div>

        <div class="status-box" id="pdfStatus"></div>

        <div class="info-box">
          <strong>ℹ️</strong> 所有处理均在浏览器本地完成，文件不会上传到服务器。
        </div>
      </div>
    `;
  }

  init() {
    this.files = [];
    this._dragIndex = null;

    const dropzone = document.getElementById('pdfDropzone');
    const input = document.getElementById('pdfInput');
    const mergeBtn = document.getElementById('pdfMergeBtn');
    const clearBtn = document.getElementById('pdfClearBtn');

    if (!dropzone || !input || !mergeBtn || !clearBtn) return;

    dropzone.addEventListener('click', () => input.click());
    input.addEventListener('change', (e) => {
      this.addFiles(e.target.files);
      input.value = '';
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      this.addFiles(e.dataTransfer.files);
    });

    mergeBtn.addEventListener('click', () => this.merge());
    clearBtn.addEventListener('click', () => this.clearAll());

    this.renderList();
  }

  setStatus(text, type) {
    const el = document.getElementById('pdfStatus');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'status-box' + (type ? ' ' + type : '');
  }

  addFiles(fileList) {
    let added = 0;
    for (const f of fileList) {
      const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      if (!isPdf) continue;
      this.files.push({ file: f, name: f.name, size: f.size });
      added++;
    }
    if (added > 0) {
      this.renderList();
      this.setStatus(`已添加 ${added} 个文件`, 'success');
    } else {
      this.setStatus('未添加任何 PDF 文件', 'error');
    }
  }

  renderList() {
    const list = document.getElementById('pdfList');
    const countEl = document.getElementById('pdfCount');
    const mergeBtn = document.getElementById('pdfMergeBtn');
    if (!list) return;

    if (countEl) countEl.textContent = this.files.length;

    if (this.files.length === 0) {
      list.innerHTML = '<div class="pdf-empty">暂无文件</div>';
      if (mergeBtn) mergeBtn.disabled = true;
      return;
    }

    list.innerHTML = this.files.map((item, i) => `
      <li class="pdf-item" draggable="true" data-index="${i}">
        <span class="pdf-item-order">${i + 1}</span>
        <div class="pdf-item-info">
          <div class="pdf-item-name" title="${this.escape(item.name)}">${this.escape(item.name)}</div>
          <div class="pdf-item-meta">${this.formatSize(item.size)}</div>
        </div>
        <button type="button" class="pdf-item-remove" data-index="${i}" title="移除">×</button>
      </li>
    `).join('');

    if (mergeBtn) mergeBtn.disabled = this.files.length < 2;

    this.bindListEvents(list);
  }

  bindListEvents(list) {
    list.querySelectorAll('.pdf-item-remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const idx = Number(e.currentTarget.dataset.index);
        this.files.splice(idx, 1);
        this.renderList();
      });
    });

    list.querySelectorAll('.pdf-item').forEach(item => {
      item.addEventListener('dragstart', (e) => {
        this._dragIndex = Number(item.dataset.index);
        item.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });
      item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        this._dragIndex = null;
      });
      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      });
      item.addEventListener('drop', (e) => {
        e.preventDefault();
        const targetIndex = Number(item.dataset.index);
        const fromIndex = this._dragIndex;
        if (fromIndex === null || fromIndex === targetIndex) return;
        const [moved] = this.files.splice(fromIndex, 1);
        this.files.splice(targetIndex, 0, moved);
        this.renderList();
      });
    });
  }

async merge() {
  if (this.files.length < 2) {
    this.setStatus('至少需要 2 个 PDF 文件', 'error');
    return;
  }
  if (typeof PDFLib === 'undefined') {
    this.setStatus('PDF 库未加载，请检查 pdf-lib 是否引入', 'error');
    return;
  }

  const mergeBtn = document.getElementById('pdfMergeBtn');
  if (mergeBtn) mergeBtn.disabled = true;
  this.setStatus('合并中...');

  try {
    const { PDFDocument } = PDFLib;
    const merged = await PDFDocument.create();

    for (const item of this.files) {
      const buf = await item.file.arrayBuffer();
      const src = await PDFDocument.load(buf, { ignoreEncryption: true });
      const pages = await merged.copyPages(src, src.getPageIndices());
      pages.forEach(p => merged.addPage(p));
    }

    const bytes = await merged.save();
    const filename = `merged-${Date.now()}.pdf`;
    const pageCount = merged.getPageCount();
    const tauri = getTauriApi();

    if (tauri) {
      try {
        const base64 = await bytesToBase64(bytes);
        const path = await tauri.invoke('pdf_save', {
          filename: filename,
          bytes: base64
        });
        this.setStatus(`已保存到 ${path}（共 ${pageCount} 页）`, 'success');
      } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        if (msg.indexOf('用户取消') !== -1) {
          this.setStatus('已取消保存', 'error');
        } else {
          this.setStatus('保存失败：' + msg, 'error');
        }
      }
      return;
    }

    // 非 Tauri（浏览器调试）降级
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.setStatus(`合并完成，共 ${pageCount} 页`, 'success');
  } catch (err) {
    console.error('[pdf-merge]', err);
    this.setStatus('合并失败：' + (err && err.message ? err.message : '未知错误'), 'error');
  } finally {
    if (mergeBtn) mergeBtn.disabled = this.files.length < 2;
  }
}

  clearAll() {
    this.files = [];
    this.renderList();
    this.setStatus('');
  }

  formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }

  escape(str) {
    return String(str).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
  }
}

ToolsRegistry.register(new PdfMergeTool());