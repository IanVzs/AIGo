function ensureTauriCompat() {
  if (typeof window === 'undefined') {
    return null;
  }

  const tauri =
    window.__TAURI__ ||
    (window.parent && window.parent !== window ? window.parent.__TAURI__ : undefined);

  if (!tauri) {
    return null;
  }

  if (!window.__TAURI__) {
    window.__TAURI__ = tauri;
  }

  if (!window.__TAURI__.core) {
    if (tauri.core && typeof tauri.core.invoke === 'function') {
      window.__TAURI__.core = tauri.core;
    } else if (typeof tauri.invoke === 'function') {
      window.__TAURI__.core = { invoke: tauri.invoke.bind(tauri) };
    }
  }

  if (!window.__TAURI__.dialog) {
    if (tauri.dialog && typeof tauri.dialog.open === 'function') {
      window.__TAURI__.dialog = tauri.dialog;
    } else if (tauri.plugin && tauri.plugin.dialog && typeof tauri.plugin.dialog.open === 'function') {
      window.__TAURI__.dialog = tauri.plugin.dialog;
    }
  }

  return window.__TAURI__;
}

function getTauriApi() {
  const tauri = ensureTauriCompat();
  const invoke = tauri && tauri.core && typeof tauri.core.invoke === 'function'
    ? tauri.core.invoke.bind(tauri.core)
    : null;
  const dialogOpen = tauri && tauri.dialog && typeof tauri.dialog.open === 'function'
    ? tauri.dialog.open.bind(tauri.dialog)
    : null;
  return { tauri, invoke, dialogOpen };
}

function waitForTauriAPI(maxAttempts = 30) {
  return new Promise((resolve) => {
    let attempts = 0;
    
    function checkTauriAPI() {
      attempts++;

      const tauri = ensureTauriCompat();
      if (tauri && tauri.core && typeof tauri.core.invoke === 'function') {
        console.log("[前端日志] Tauri API 已准备就绪");
        resolve({ available: true });
      } else if (attempts >= maxAttempts) {
        console.log("[前端日志] Tauri API 加载超时，将在非 Tauri 模式下运行");
        resolve({ available: false });
      } else {
        console.log("[前端日志] 等待全局 Tauri API...");
        setTimeout(checkTauriAPI, 100);
      }
    }
    
    checkTauriAPI();
  });
}

ThemeManager.initIframePage();

function log(message, isError = false) {
  const logMessage = `${isError ? '错误' : '信息'}: ${message}`;
  
  if (isError) {
    console.error(`[前端日志] ${logMessage}`);
  } else {
    console.log(`[前端日志] ${logMessage}`);
  }
  
  const tauri = ensureTauriCompat();
  if (tauri && tauri.core && typeof tauri.core.invoke === 'function') {
    tauri.core.invoke("log_frontend_message", { message: logMessage })
      .catch(logError => {
        console.error("[前端日志] 发送日志到后端失败:", logError);
      });
  }
}

let selectedFiles = [];

/* ================================================================ */
/*                       处理模式（路由）选择器                        */
/* ================================================================ */
/* 默认 auto（自动识别），用户可手动锁定到某个具体链路；            */
/* 若拉取 /routes 失败则降级为仅有"自动识别"一项，不影响发送。      */

const DEFAULT_ROUTE = {
  id: 'auto',
  label: '自动识别',
  icon: '✦',
  description: '按关键词与大模型自动挑选最合适的处理链路（推荐）。',
  default: true,
};

let availableRoutes = [DEFAULT_ROUTE];
let selectedRouteId = 'auto';

function getRouteById(id) {
  return availableRoutes.find(r => r.id === id) || DEFAULT_ROUTE;
}

function updateModeChip() {
  const chip = document.getElementById('modeChip');
  const iconEl = document.getElementById('modeChipIcon');
  const labelEl = document.getElementById('modeChipLabel');
  if (!chip || !iconEl || !labelEl) return;
  const route = getRouteById(selectedRouteId);
  iconEl.textContent = route.icon || '✦';
  labelEl.textContent = route.label || route.id;
  chip.dataset.mode = route.id;
  chip.classList.toggle('locked', route.id !== 'auto');
  chip.title = route.id === 'auto'
    ? '当前由服务端自动识别处理分支，点此切换'
    : `本次强制使用「${route.label}」，点此切换`;
}

function renderModeMenu() {
  const menu = document.getElementById('modeMenu');
  if (!menu) return;
  menu.innerHTML = '';
  
  const header = document.createElement('div');
  header.className = 'mode-menu-header';
  header.textContent = '处理模式';
  menu.appendChild(header);
  
  const sub = document.createElement('div');
  sub.className = 'mode-menu-sub';
  sub.textContent = '选择本次对话走哪条链路，不确定就交给"自动识别"。';
  menu.appendChild(sub);
  
  availableRoutes.forEach(route => {
    const opt = document.createElement('div');
    opt.className = 'mode-option' + (route.id === selectedRouteId ? ' selected' : '');
    opt.setAttribute('role', 'menuitemradio');
    opt.setAttribute('aria-checked', route.id === selectedRouteId ? 'true' : 'false');
    opt.dataset.routeId = route.id;
    
    const icon = document.createElement('span');
    icon.className = 'opt-icon';
    icon.textContent = route.icon || '•';
    
    const body = document.createElement('div');
    body.className = 'opt-body';
    
    const title = document.createElement('div');
    title.className = 'opt-title';
    title.textContent = route.label || route.id;
    if (route.id === 'auto') {
      const tag = document.createElement('span');
      tag.className = 'opt-tag';
      tag.textContent = '默认';
      title.appendChild(tag);
    }
    body.appendChild(title);
    
    if (route.description) {
      const desc = document.createElement('div');
      desc.className = 'opt-desc';
      desc.textContent = route.description;
      body.appendChild(desc);
    }
    
    const check = document.createElement('span');
    check.className = 'opt-check';
    check.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><polyline points="20 6 9 17 4 12"/></svg>';
    
    opt.appendChild(icon);
    opt.appendChild(body);
    opt.appendChild(check);
    
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      selectedRouteId = route.id;
      updateModeChip();
      renderModeMenu();
      closeModeMenu();
    });
    
    menu.appendChild(opt);
  });
}

function openModeMenu() {
  const menu = document.getElementById('modeMenu');
  const chip = document.getElementById('modeChip');
  if (!menu || !chip) return;
  menu.classList.add('show');
  chip.classList.add('open');
  chip.setAttribute('aria-expanded', 'true');
}

function closeModeMenu() {
  const menu = document.getElementById('modeMenu');
  const chip = document.getElementById('modeChip');
  if (!menu || !chip) return;
  menu.classList.remove('show');
  chip.classList.remove('open');
  chip.setAttribute('aria-expanded', 'false');
}

function toggleModeMenu() {
  const menu = document.getElementById('modeMenu');
  if (!menu) return;
  if (menu.classList.contains('show')) closeModeMenu();
  else openModeMenu();
}

// AI 已切换为原生 Rust 实现，目前只有「自动识别」一种模式；
// 未来若扩展处理链路（如「SQL 优化」「Redis 命令解释」），在这里追加即可。
function loadAvailableRoutes() {
  availableRoutes = [DEFAULT_ROUTE];
  updateModeChip();
  renderModeMenu();
}

function initModeSelector() {
  const chip = document.getElementById('modeChip');
  if (!chip) return;
  chip.setAttribute('aria-haspopup', 'menu');
  chip.setAttribute('aria-expanded', 'false');
  
  chip.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleModeMenu();
  });
  
  document.addEventListener('click', (e) => {
    const menu = document.getElementById('modeMenu');
    if (!menu || !menu.classList.contains('show')) return;
    if (!menu.contains(e.target) && !chip.contains(e.target)) {
      closeModeMenu();
    }
  });
  
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModeMenu();
  });
  
  updateModeChip();
  renderModeMenu();
  loadAvailableRoutes();
}

function updateAttachmentBar() {
  const bar = document.getElementById('attachmentBar');
  if (!bar) return;
  
  bar.innerHTML = '';
  bar.classList.toggle('has-files', selectedFiles.length > 0);
  
  selectedFiles.forEach((path, i) => {
    const name = path.split(/[/\\]/).pop();
    const item = document.createElement('span');
    item.className = 'attachment-item';
    item.innerHTML = `<svg class="file-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg><span class="file-name">${name}</span><button class="remove-btn" title="移除">×</button>`;
    item.querySelector('.remove-btn').onclick = e => { e.stopPropagation(); selectedFiles.splice(i, 1); updateAttachmentBar(); };
    bar.appendChild(item);
  });
}

async function handleFileUpload() {
  const tauri = ensureTauriCompat();
  console.log('开始选择文件...');
  console.log('Tauri 可用:', !!tauri);
  console.log('Tauri dialog 可用:', !!(tauri && tauri.dialog));
  
  try {
    if (tauri) {
      console.log('在 Tauri 环境中运行');
      
      if (tauri.dialog && typeof tauri.dialog.open === 'function') {
        console.log('使用 Tauri 文件对话框...');
        try {
          const files = await tauri.dialog.open({
            multiple: true,
            filters: [
              {
                name: 'All Files',
                extensions: ['*']
              }
            ],
            defaultPath: '',
            title: '选择文件',
            directory: false
          });
          
          console.log('Tauri dialog 返回:', files);
          
          if (files && (Array.isArray(files) ? files.length > 0 : files)) {
            const filePaths = Array.isArray(files) ? files : [files];
            console.log('文件路径数组:', filePaths);
            selectedFiles = filePaths;
            updateAttachmentBar();
            console.log('文件选择成功，路径:', selectedFiles);
          }
        } catch (dialogError) {
          console.error('Tauri 对话框失败:', dialogError);
          document.getElementById('fileInput').click();
        }
      } else {
        console.log('Tauri dialog 不可用，使用原生文件输入...');
        document.getElementById('fileInput').click();
      }
    } else {
      console.log('不在 Tauri 环境中，使用原生文件输入...');
      document.getElementById('fileInput').click();
    }
  } catch (error) {
    console.error('文件选择失败:', error);
    document.getElementById('fileInput').click();
  }
}

function handleNativeFileUpload(event) {
  const files = event.target.files;
  console.log('原生文件输入返回:', files);
  
  if (files.length > 0) {
    const filePaths = Array.from(files).map(file => {
      const path = file.path || file.fullPath || file.name;
      console.log('文件信息:', {
        name: file.name,
        path: file.path,
        fullPath: file.fullPath,
        webkitRelativePath: file.webkitRelativePath,
        finalPath: path
      });
      return path;
    });
    
    console.log('文件路径数组（原生）:', filePaths);
    selectedFiles = filePaths;
    updateAttachmentBar();
    console.log('原生文件选择成功，路径:', selectedFiles);
  }
}

function openTableWindow(tableDataUrl) {
  const tableWindow = window.open(
    tableDataUrl,
    '_blank'
  );
  
  if (!tableWindow) {
    alert('请允许弹出窗口以查看表格数据');
  }
}

let statusHideTimeout = null;
let lastBackendStatus = null;

const STATUS_META = {
  online:     { icon: 'dot',     title: '后端已连接',       showAction: false },
  offline:    { icon: 'dot',     title: '后端未连接',       showAction: true  },
  warning:    { icon: 'dot',     title: '后端状态异常',     showAction: true  },
  restarting: { icon: 'spinner', title: '正在重启后端…',    showAction: false },
  error:      { icon: 'dot',     title: '后端检测出错',     showAction: true  },
  checking:   { icon: 'spinner', title: '正在检查后端状态…', showAction: false },
};

function paintStatus(state, text) {
  const statusDiv = document.getElementById('backend-status');
  if (!statusDiv) return;
  const meta = STATUS_META[state] || STATUS_META.error;
  
  statusDiv.className = `status ${state}`;
  statusDiv.innerHTML = '';
  
  if (meta.icon === 'spinner') {
    const spin = document.createElement('span');
    spin.className = 'status-spinner';
    statusDiv.appendChild(spin);
  } else {
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    statusDiv.appendChild(dot);
  }
  
  const label = document.createElement('span');
  label.className = 'status-text';
  label.textContent = text || meta.title;
  statusDiv.appendChild(label);
  
  if (meta.showAction) {
    const action = document.createElement('button');
    action.className = 'status-action';
    action.type = 'button';
    action.textContent = '去设置';
    action.onclick = (e) => {
      e.stopPropagation();
      requestOpenSettings();
    };
    statusDiv.appendChild(action);
  }
}

function showStatus(state, text, autoHideMs) {
  const statusDiv = document.getElementById('backend-status');
  if (!statusDiv) return;
  
  paintStatus(state, text);
  statusDiv.classList.remove('hidden');
  
  if (statusHideTimeout) {
    clearTimeout(statusHideTimeout);
    statusHideTimeout = null;
  }
  if (autoHideMs && autoHideMs > 0) {
    statusHideTimeout = setTimeout(() => {
      statusDiv.classList.add('hidden');
    }, autoHideMs);
  }
}

function hideStatus() {
  const statusDiv = document.getElementById('backend-status');
  if (statusDiv) statusDiv.classList.add('hidden');
}

function requestOpenSettings() {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'switchTab', tab: 'settings' }, '*');
    }
  } catch (e) {
    console.warn('requestOpenSettings failed', e);
  }
}

function setSendEnabled(enabled) {
  const sendBtn = document.querySelector('.btn-send');
  if (sendBtn) sendBtn.disabled = !enabled;
}

// AI 现在为原生 Rust 实现，始终可用（除非未配置任何模型）。
// 已移除 Python 后端状态检测逻辑。
function checkBackendStatus() {
  // 保持发送按钮可用
  setSendEnabled(true);
  // 如需，可在此扩展 AI 健康检查（例如调用一个轻量 ping）
}

/* ================================================================ */
/*                        Markdown 渲染                              */
/* ================================================================ */
/* 每条 AI 消息独立控制是否按 Markdown 渲染；不存在全局开关。         */
/* 通过 .ai-content[data-md] 读取当前模式：'1' 渲染、'0' 原文。       */

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMarkdown(src) {
  if (!src) return '';
  
  const codeBlocks = [];
  const inlineCodes = [];
  
  let s = src.replace(/\r\n/g, '\n');
  
  s = s.replace(/```([\w-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push({ lang: (lang || '').trim(), code: code.replace(/\n$/, '') });
    return `\x00CB${idx}\x00`;
  });
  
  s = s.replace(/`([^`\n]+?)`/g, (_, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(code);
    return `\x00IC${idx}\x00`;
  });
  
  s = escapeHtml(s);
  
  const lines = s.split('\n');
  const out = [];
  let i = 0;
  let paragraph = [];
  
  const flushParagraph = () => {
    if (paragraph.length) {
      const p = paragraph.join('\n');
      if (p.trim()) out.push(`<p>${inlineFormat(p).replace(/\n/g, '<br>')}</p>`);
      paragraph = [];
    }
  };
  
  function inlineFormat(t) {
    t = t.replace(/\*\*([^\*\n]+?)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
    t = t.replace(/(^|[^\w*])\*([^\*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
    t = t.replace(/(^|[^\w_])_([^_\n]+?)_(?!_)/g, '$1<em>$2</em>');
    t = t.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
    t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => {
      return `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;
    });
    return t;
  }
  
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    
    if (trimmed === '') {
      flushParagraph();
      i++;
      continue;
    }
    
    const h = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (h) {
      flushParagraph();
      const level = h[1].length;
      out.push(`<h${level}>${inlineFormat(h[2])}</h${level}>`);
      i++;
      continue;
    }
    
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      out.push('<hr>');
      i++;
      continue;
    }
    
    if (/^>\s?/.test(trimmed)) {
      flushParagraph();
      const block = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        block.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${inlineFormat(block.join('<br>'))}</blockquote>`);
      continue;
    }
    
    const isUl = /^[-*+]\s+/.test(trimmed);
    const isOl = /^\d+\.\s+/.test(trimmed);
    if (isUl || isOl) {
      flushParagraph();
      const tag = isUl ? 'ul' : 'ol';
      const items = [];
      while (i < lines.length) {
        const lt = lines[i].trim();
        if (isUl ? /^[-*+]\s+/.test(lt) : /^\d+\.\s+/.test(lt)) {
          const content = lt.replace(isUl ? /^[-*+]\s+/ : /^\d+\.\s+/, '');
          items.push(`<li>${inlineFormat(content)}</li>`);
          i++;
        } else {
          break;
        }
      }
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }
    
    if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:\-|]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flushParagraph();
      const headerCells = line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        const cells = lines[i].trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
        rows.push(cells);
        i++;
      }
      let table = '<table><thead><tr>';
      headerCells.forEach(c => { table += `<th>${inlineFormat(c)}</th>`; });
      table += '</tr></thead><tbody>';
      rows.forEach(r => {
        table += '<tr>';
        r.forEach(c => { table += `<td>${inlineFormat(c)}</td>`; });
        table += '</tr>';
      });
      table += '</tbody></table>';
      out.push(table);
      continue;
    }
    
    paragraph.push(line);
    i++;
  }
  flushParagraph();
  
  let html = out.join('\n');
  
  html = html.replace(/\x00IC(\d+)\x00/g, (_, idx) => {
    return `<code class="md-inline">${escapeHtml(inlineCodes[parseInt(idx, 10)])}</code>`;
  });
  
  html = html.replace(/\x00CB(\d+)\x00/g, (_, idx) => {
    const { lang, code } = codeBlocks[parseInt(idx, 10)];
    const langLabel = lang || 'text';
    return (
      `<pre class="md-pre" data-lang="${escapeHtml(lang)}">` +
        `<div class="md-pre-header">` +
          `<span>${escapeHtml(langLabel)}</span>` +
          `<button type="button" class="md-pre-copy" data-code="${encodeURIComponent(code)}">复制</button>` +
        `</div>` +
        `<code>${escapeHtml(code)}</code>` +
      `</pre>`
    );
  });
  
  return html;
}

function isAiContentMarkdown(contentEl) {
  return (contentEl.dataset.md || '1') !== '0';
}

function paintAiContent(contentEl) {
  const raw = contentEl.dataset.raw || '';
  if (isAiContentMarkdown(contentEl)) {
    contentEl.classList.add('markdown');
    contentEl.innerHTML = renderMarkdown(raw);
  } else {
    contentEl.classList.remove('markdown');
    contentEl.textContent = raw;
  }
}

/* ================================================================ */
/*                       复制 / 自动滚动 辅助                          */
/* ================================================================ */

const COPY_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

async function copyToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}

function flashCopied(btn, labelEl, okText = '已复制', failText = '复制失败') {
  btn.classList.add('copied');
  const original = labelEl ? labelEl.textContent : '';
  if (labelEl) labelEl.textContent = okText;
  setTimeout(() => {
    btn.classList.remove('copied');
    if (labelEl) labelEl.textContent = original || '复制';
  }, 1500);
}

function ensureMsgActions(msgEl) {
  let actions = msgEl.querySelector(':scope > .msg-actions');
  if (!actions) {
    actions = document.createElement('div');
    actions.className = 'msg-actions';
    msgEl.appendChild(actions);
  }
  return actions;
}

function makeCopyButton(getText) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-action-btn';
  btn.title = '复制内容';
  
  const icon = document.createElement('span');
  icon.innerHTML = COPY_ICON_SVG;
  const label = document.createElement('span');
  label.textContent = '复制';
  btn.appendChild(icon);
  btn.appendChild(label);
  
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const text = getText();
    const ok = await copyToClipboard(text);
    if (ok) {
      icon.innerHTML = CHECK_ICON_SVG;
      flashCopied(btn, label, '已复制');
      setTimeout(() => { icon.innerHTML = COPY_ICON_SVG; }, 1500);
    } else {
      flashCopied(btn, label, '复制失败');
    }
  });
  
  return btn;
}

function makeMarkdownToggleButton(contentEl) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-action-btn md-toggle';
  btn.title = '切换 Markdown 渲染 / 原文';
  
  const icon = document.createElement('span');
  icon.innerHTML = (
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<rect x="3" y="6" width="18" height="12" rx="2" ry="2"/>' +
      '<path d="M7 14V10l2 2 2-2v4"/>' +
      '<path d="M14 10v4"/>' +
      '<path d="M17 10v4l-1.5-1.5"/>' +
    '</svg>'
  );
  const label = document.createElement('span');
  btn.appendChild(icon);
  btn.appendChild(label);
  
  const syncLabel = () => {
    const isMd = isAiContentMarkdown(contentEl);
    label.textContent = isMd ? 'Markdown' : '原文';
    btn.classList.toggle('active', isMd);
    btn.setAttribute('aria-pressed', isMd ? 'true' : 'false');
  };
  syncLabel();
  
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = isAiContentMarkdown(contentEl) ? '0' : '1';
    contentEl.dataset.md = next;
    paintAiContent(contentEl);
    syncLabel();
    autoScrollToBottom();
  });
  
  return btn;
}

function addCopyActionRow(msgEl, getText) {
  const actions = ensureMsgActions(msgEl);
  actions.appendChild(makeCopyButton(getText));
  return actions;
}

function addAiActionRow(msgEl, contentEl) {
  const actions = ensureMsgActions(msgEl);
  if (contentEl) {
    actions.appendChild(makeMarkdownToggleButton(contentEl));
  }
  const getText = () => (contentEl ? (contentEl.dataset.raw || contentEl.textContent || '') : '');
  actions.appendChild(makeCopyButton(getText));
  return actions;
}

let userStickyAtBottom = true;
function getChatScrollEl() {
  return document.getElementById('chatScroll');
}
function isNearBottom(el, threshold = 80) {
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}
function autoScrollToBottom(force = false) {
  const el = getChatScrollEl();
  if (!el) return;
  if (force || userStickyAtBottom) {
    el.scrollTop = el.scrollHeight;
  }
}
function initAutoScroll() {
  const el = getChatScrollEl();
  if (!el) return;
  userStickyAtBottom = true;
  el.addEventListener('scroll', () => {
    userStickyAtBottom = isNearBottom(el);
  }, { passive: true });
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest && e.target.closest('.md-pre-copy');
  if (!btn) return;
  e.stopPropagation();
  const encoded = btn.getAttribute('data-code') || '';
  const text = decodeURIComponent(encoded);
  copyToClipboard(text).then((ok) => {
    const original = btn.textContent;
    btn.textContent = ok ? '已复制' : '复制失败';
    btn.classList.toggle('copied', !!ok);
    setTimeout(() => {
      btn.textContent = original || '复制';
      btn.classList.remove('copied');
    }, 1500);
  });
});

async function send() {
  const prompt = document.getElementById("prompt").value;
  const messages = document.getElementById("messages");
  
  if (!prompt.trim()) return;

  const userMsg = document.createElement("div");
  userMsg.className = "msg user";
  const userContent = document.createElement("div");
  userContent.className = "msg-content";
  userContent.textContent = prompt;
  userMsg.appendChild(userContent);
  addCopyActionRow(userMsg, () => prompt);
  messages.appendChild(userMsg);
  
  userStickyAtBottom = true;
  autoScrollToBottom(true);
  
  const ai = document.createElement("div");
  ai.className = "msg ai";
  messages.appendChild(ai);
  
  document.getElementById("prompt").value = "";
  const textarea = document.getElementById("prompt");
  textarea.style.height = 'auto';
  
  log(`发送消息: ${prompt}`);
  if (selectedFiles.length > 0) {
    log(`携带文件: ${selectedFiles.join(', ')}`);
  }

  // 显示「正在思考」占位骨架
  const thinking = document.createElement('div');
  thinking.className = 'msg-content thinking-indicator';
  thinking.innerHTML =
    '<span class="thinking-spinner"></span>' +
    '<span class="thinking-text">AI 正在思考…</span>';
  ai.appendChild(thinking);
  autoScrollToBottom();

  let aiContentDiv = null;

  function ensureAiContent() {
    if (!aiContentDiv) {
      if (thinking && thinking.parentNode) thinking.parentNode.removeChild(thinking);
      const msgContent = document.createElement('div');
      msgContent.className = 'msg-content';
      ai.appendChild(msgContent);

      const innerContent = document.createElement('div');
      innerContent.className = 'ai-content';
      innerContent.dataset.raw = '';
      msgContent.appendChild(innerContent);
      aiContentDiv = innerContent;
    }
    return aiContentDiv;
  }

  function appendToAiContent(text) {
    const el = ensureAiContent();
    el.dataset.raw = (el.dataset.raw || '') + text;
    paintAiContent(el);
    autoScrollToBottom();
  }

  // 前端模拟打字流式输出（原生 AI 暂为非流式返回，按字符节流喂入）
  async function streamReplyToContent(text) {
    if (!text) {
      appendToAiContent('(无回复)');
      return;
    }
    const chars = Array.from(text);
    const chunkSize = Math.max(1, Math.floor(chars.length / 80));
    let i = 0;
    while (i < chars.length) {
      const end = Math.min(chars.length, i + chunkSize);
      appendToAiContent(chars.slice(i, end).join(''));
      i = end;
      if (i < chars.length) await new Promise(r => setTimeout(r, 18));
    }
  }

  try {
    const { invoke } = getTauriApi();
    if (typeof invoke !== 'function') {
      throw new Error('Tauri invoke 不可用');
    }
    const promptForAi = selectedFiles.length > 0
      ? prompt + '\n\n[用户提到的本地文件路径]\n' + selectedFiles.join('\n')
      : prompt;

    const result = await invoke('ai_chat', { prompt: promptForAi, system: null });
    const reply = (result && result.reply) || '';
    const profileId = (result && result.profile_id) || '';
    if (profileId) log(`AI 回复（profile: ${profileId}）`);

    await streamReplyToContent(reply);

    log('消息处理完成');

    if (aiContentDiv) {
      addAiActionRow(ai, aiContentDiv);
    }
    autoScrollToBottom();

    selectedFiles = [];
    updateAttachmentBar();
  } catch (error) {
    if (thinking && thinking.parentNode) thinking.parentNode.removeChild(thinking);
    const errorMsg = `请求失败: ${error && error.message ? error.message : error}`;
    const msgContent = document.createElement('div');
    msgContent.className = 'msg-content';
    const inner = document.createElement('div');
    inner.className = 'ai-content';
    inner.dataset.raw =
      `${errorMsg}\n\n请检查「设置 → AI 模型」中是否配置了可用的模型。`;
    inner.textContent = inner.dataset.raw;
    msgContent.appendChild(inner);
    ai.innerHTML = '';
    ai.appendChild(msgContent);
    ai.className = 'msg ai error';
    addCopyActionRow(ai, () => inner.dataset.raw);
    autoScrollToBottom();
    log(errorMsg, true);

    selectedFiles = [];
    updateAttachmentBar();
  }
}


window.addEventListener("load", async () => {
  const tauriStatus = await waitForTauriAPI();
  
  console.log("[前端日志] 页面加载完成，准备检查后端状态...");
  console.log("[前端日志] Tauri 状态:", tauriStatus.available ? "可用" : "不可用");
  if (typeof window !== 'undefined' && window.__TAURI__) {
    console.log("[前端日志] window.__TAURI__ 存在:", true);
    console.log("[前端日志] window.__TAURI__.invoke 存在:", typeof window.__TAURI__.invoke === 'function');
  } else {
    console.log("[前端日志] window.__TAURI__ 不存在:", true);
  }
  
  initAutoScroll();
  // 已移除 Python 后端状态轮询（AI 现为原生实现，始终可用）
  
  initEmojiPicker();
  initModeSelector();
});

const EMOJI_DATA = {
  categories: [
    {
      name: '表情',
      icon: '😀',
      emojis: '😀😃😄😁😅😂🤣😊😇🙂🙃😉😌😍🥰😘😗😙😚😋😛😜🤪😝🤑🤗🤭🤫🤔🤐🤨😐😑😶😏😒🙄😬🤥😔😪🤤😴😷🤒🤕🤢🤮🤧🥵🥶🥴😵🤯🤠🥳😎🤓🧐😕😟🙁☹️😮😯😲😳🥺😦😧😨😰😥😢😭😱😖😣😞😓😩😫🥱😤😡😠🤬'
    },
    {
      name: '手势',
      icon: '👍',
      emojis: '👍👎👏🙌🤝🙏💪✌️🤞👌🤙👋🤲👐✋🤚🖐️🖖🤟🤘🤏✍️👆👇👈👉☝️🤞🖕'
    },
    {
      name: '爱心',
      icon: '❤️',
      emojis: '❤️🧡💛💚💙💜🖤🤍🤎💔❣️💕💞💓💗💖💘💝💟'
    },
    {
      name: '符号',
      icon: '��',
      emojis: '🔥✨🎉🎊💯✅❌⭐🌟💫🌈🔔🔕💬💭🗯️♠️♣️♥️♦️⚠️⛔☢️☣️🔼🔽➡️⬅️⬆️⬇️↗️↘️↙️↖️♻️⚜️🔱📛🔰✳️❇️❎✴️❓❔❕❗⁉️‼️〽️'
    },
    {
      name: '自然',
      icon: '🌸',
      emojis: '☀️🌙⭐🌟💫☁️⛅⛈️🌤️🌈⚡❄️💧🌊🌸🌺🌹🌻🌼🌷🌱🌲🌳🍀🍁🍂🍃🌾🌵🌴'
    },
    {
      name: '动物',
      icon: '🐱',
      emojis: '🐱🐶🐭🐹🐰🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🐔🐧🐦🐤🐣🐥🦆🦅🦉🦇🐺🐗🐴🦄🐝🐛🦋🐌🐞🐜🦟🦗🕷️🦂🐢🐍🦎🦖🦕🐙🦑🦐🦞🦀🐡🐠🐟🐬🐳🐋🦈🐊🐅🐆🦓🦍🦧🦛🐘🦏🐪🐫🦒🦘🐃🐂🐄🐎🐖🐏🐑🦙🐐🦌🐕🐩🦮🐈🐓🦃🦚🦜🦢🦩🕊️🐇🦝🦨🦡🦦🦥🐁🐀🐿️🦔'
    },
    {
      name: '食物',
      icon: '🍎',
      emojis: '🍎🍐🍊🍋🍌🍉🍇🍓🫐🍈🍒🍑🥭🍍🥥🥝🍅🍆🥑🥦🥬🥒🌶️🫑🌽🥕🫒🧄🧅🥔🍠🥐🥯🍞🥖🥨🧀🥚🍳🧈🥞🧇🥓🥩🍗🍖🦴🌭🍔🍟🍕🫓🥪🥙🧆🌮🌯🫔🥗🥘🫕🍝🍜🍲🍛🍣🍱🥟🦪🍤🍙🍚🍘🍥🥠🥮🍢🍡🍧🍨🍦🥧🧁🍰🎂🍮🍭🍬🍫🍿🍩🍪🌰🥜🍯🥛🍼☕🫖🍵🍶🍾🍷🍸🍹🍺🍻🥂🥃🥤🧋🧃🧉🧊🥢🍽️🍴🥄🔪🏺'
    },
    {
      name: '运动',
      icon: '⚽',
      emojis: '⚽🏀🏈⚾🥎🎾🏐🏉🥏🎱🪀🏓🏸🏒🏑🥍🏏🪃🥅⛳🪁🏹🎣🤿🥊🥋🎽🛹🛼🛷⛸️🥌🎿⛷️🏂🪂🏋️🤼🤸🤺⛹️🤾🏌️🏇🧘🏄🏊🤽🚣🧗🚴🚵🤹🛹'
    },
    {
      name: '更多',
      icon: '📌',
      emojis: '💡🔋🔌💻🖥️🖨️⌨️🖱️🖲️💽💾💿📀🧮🎥🎞️📽️🎬📺📷📸📹📼🔍🔎🕯️💡🔦🏮📔📕📖📗📘📙📚📓📒📃📜📄📰🗞️📑🔖🏷️💰💴💵💶💷💸💳🧾💹✉️📧📨📩📤📥📦📫📪📬📭📮🗳️✏️✒️🖋️🖊️🖌️🖍️📝💼📁📂🗂️📅📆🗒️🗓️📇📈📉📊📋📌📍📎🖇️📏📐✂️🗃️🗄️🗑️🔒🔓🔏🔐🔑🗝️'
    }
  ]
};

function initEmojiPicker() {
  const emojiPicker = document.getElementById('emojiPicker');
  const emojiBtn = document.getElementById('emojiBtn');
  const emojiGrid = document.getElementById('emojiGrid');
  const textarea = document.getElementById('prompt');
  
  if (!emojiPicker || !emojiBtn || !emojiGrid || !textarea) {
    console.error('Emoji elements not found');
    return;
  }
  
  const categoryTabs = document.createElement('div');
  categoryTabs.className = 'emoji-tabs';
  
  EMOJI_DATA.categories.forEach((category, index) => {
    const tab = document.createElement('button');
    tab.className = 'emoji-tab' + (index === 0 ? ' active' : '');
    tab.textContent = category.icon;
    tab.title = category.name;
    tab.onclick = () => {
      categoryTabs.querySelectorAll('.emoji-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      renderEmojis(category.emojis);
    };
    categoryTabs.appendChild(tab);
  });
  emojiPicker.insertBefore(categoryTabs, emojiGrid);
  
  function renderEmojis(emojiString) {
    emojiGrid.innerHTML = '';
    [...emojiString].forEach(emoji => {
      const item = document.createElement('span');
      item.className = 'emoji-item';
      item.textContent = emoji;
      item.onclick = () => {
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const text = textarea.value;
        textarea.value = text.substring(0, start) + emoji + text.substring(end);
        textarea.selectionStart = textarea.selectionEnd = start + emoji.length;
        textarea.focus();
        emojiPicker.classList.remove('show');
      };
      emojiGrid.appendChild(item);
    });
  }
  
  renderEmojis(EMOJI_DATA.categories[0].emojis);
  
  emojiBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    emojiPicker.classList.toggle('show');
  });
  
  document.addEventListener('click', (e) => {
    if (!emojiPicker.contains(e.target) && !emojiBtn.contains(e.target)) {
      emojiPicker.classList.remove('show');
    }
  });
}
