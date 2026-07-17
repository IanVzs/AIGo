// Copyright (c) 2026 IanVzs. All rights reserved.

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
/*                           模型选择器                              */
/* ================================================================ */
/* 复用底部胶囊：列出「设置 → AI 模型」里配置好的 profile，可为每个对话    */
/* 单独锁定一个模型；选「自动」则走主备链。选择随会话持久化。              */

const AUTO_MODEL = { id: 'auto', name: '自动', desc: '按主备链自动选择（主模型优先，失败回退）。' };

let llmProfiles = [];
let llmPrimaryId = null;

function profileById(id) {
  return llmProfiles.find(p => p.id === id) || null;
}

function currentModelId() {
  const s = currentSession();
  return (s && s.model) ? s.model : 'auto';
}

function shortUrl(u) {
  try { return new URL(u).host; }
  catch (e) { return String(u || '').replace(/^https?:\/\//, '').split('/')[0]; }
}

function modelDisplayName(id) {
  if (!id || id === 'auto') {
    const primary = llmPrimaryId ? profileById(llmPrimaryId) : null;
    return primary ? `自动 · ${primary.name}` : '自动';
  }
  const p = profileById(id);
  return p ? p.name : '已删除的模型';
}

async function loadProfiles() {
  const invoke = backendInvoke();
  if (!invoke) return;
  try {
    const state = await invoke('get_llm_profiles');
    llmProfiles = (state && Array.isArray(state.profiles)) ? state.profiles : [];
    llmPrimaryId = (state && state.primary_id) || null;
  } catch (e) {
    log('加载模型列表失败: ' + e, true);
    llmProfiles = [];
  }
  updateModelChip();
  renderModelMenu();
}

function updateModelChip() {
  const chip = document.getElementById('modeChip');
  const iconEl = document.getElementById('modeChipIcon');
  const labelEl = document.getElementById('modeChipLabel');
  if (!chip || !iconEl || !labelEl) return;
  const id = currentModelId();
  const isAuto = !id || id === 'auto';
  iconEl.textContent = isAuto ? '✦' : '◆';
  labelEl.textContent = modelDisplayName(id);
  chip.dataset.mode = id;
  chip.classList.toggle('locked', !isAuto);
  chip.title = isAuto
    ? '当前自动选择模型，点此为本对话指定模型'
    : `本对话固定使用「${modelDisplayName(id)}」，点此切换`;
}

function renderModelMenu() {
  const menu = document.getElementById('modeMenu');
  if (!menu) return;
  const selected = currentModelId();
  menu.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'mode-menu-header';
  header.textContent = '选择模型';
  menu.appendChild(header);

  const sub = document.createElement('div');
  sub.className = 'mode-menu-sub';
  sub.textContent = llmProfiles.length
    ? '为当前对话指定模型；选「自动」走主备链。'
    : '还没有配置模型，去「设置 → AI 模型」添加后即可在此选择。';
  menu.appendChild(sub);

  const options = [AUTO_MODEL].concat(llmProfiles.map(p => ({
    id: p.id,
    name: p.name,
    desc: (p.model || '') + (p.base_url ? ' · ' + shortUrl(p.base_url) : ''),
  })));

  options.forEach(opt => {
    const isSel = (opt.id === selected) || (opt.id === 'auto' && (!selected || selected === 'auto'));
    const el = document.createElement('div');
    el.className = 'mode-option' + (isSel ? ' selected' : '');
    el.setAttribute('role', 'menuitemradio');
    el.setAttribute('aria-checked', isSel ? 'true' : 'false');

    const icon = document.createElement('span');
    icon.className = 'opt-icon';
    icon.textContent = opt.id === 'auto' ? '✦' : '◆';

    const body = document.createElement('div');
    body.className = 'opt-body';
    const title = document.createElement('div');
    title.className = 'opt-title';
    title.textContent = opt.name;
    if (opt.id === 'auto') {
      const tag = document.createElement('span');
      tag.className = 'opt-tag';
      tag.textContent = '默认';
      title.appendChild(tag);
    } else if (opt.id === llmPrimaryId) {
      const tag = document.createElement('span');
      tag.className = 'opt-tag';
      tag.textContent = '主模型';
      title.appendChild(tag);
    }
    body.appendChild(title);
    if (opt.desc) {
      const desc = document.createElement('div');
      desc.className = 'opt-desc';
      desc.textContent = opt.desc;
      body.appendChild(desc);
    }

    const check = document.createElement('span');
    check.className = 'opt-check';
    check.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="16" height="16"><polyline points="20 6 9 17 4 12"/></svg>';

    el.appendChild(icon);
    el.appendChild(body);
    el.appendChild(check);

    el.addEventListener('click', (e) => {
      e.stopPropagation();
      setSessionModel(opt.id);
      closeModeMenu();
    });

    menu.appendChild(el);
  });
}

async function setSessionModel(id) {
  const s = currentSession();
  if (!s) return;
  s.model = id || 'auto';
  s.updatedAt = Date.now();
  await storeSaveSession(s);
  updateModelChip();
  renderModelMenu();
}

function openModeMenu() {
  const menu = document.getElementById('modeMenu');
  const chip = document.getElementById('modeChip');
  if (!menu || !chip) return;
  renderModelMenu();
  menu.classList.add('show');
  chip.classList.add('open');
  chip.setAttribute('aria-expanded', 'true');
  // 每次打开都拉一次最新模型列表：设置页新增/删除的模型即时可见
  loadProfiles();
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

  updateModelChip();
  renderModelMenu();
}

/* ================================================================ */
/*                            附件                                   */
/* ================================================================ */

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

function isDialogCancelError(err) {
  const msg = String(err && (err.message || err) || '').toLowerCase();
  return (
    msg.includes('cancel') ||
    msg.includes('dismiss') ||
    msg.includes('abort') ||
    msg.includes('用户已取消')
  );
}

async function handleFileUpload() {
  const tauri = ensureTauriCompat();
  try {
    if (tauri) {
      if (tauri.dialog && typeof tauri.dialog.open === 'function') {
        try {
          const files = await tauri.dialog.open({
            multiple: true,
            filters: [{ name: 'All Files', extensions: ['*'] }],
            defaultPath: '',
            title: '选择文件',
            directory: false
          });

          // Esc / 取消：dialog 通常 resolve null，不当作错误
          if (!files || (Array.isArray(files) && files.length === 0)) return;

          const filePaths = Array.isArray(files) ? files : [files];
          selectedFiles = filePaths;
          updateAttachmentBar();
        } catch (dialogError) {
          if (isDialogCancelError(dialogError)) return;
          console.error('Tauri 对话框失败:', dialogError);
          document.getElementById('fileInput').click();
        }
      } else {
        document.getElementById('fileInput').click();
      }
    } else {
      document.getElementById('fileInput').click();
    }
  } catch (error) {
    if (isDialogCancelError(error)) return;
    console.error('文件选择失败:', error);
    document.getElementById('fileInput').click();
  }
}

function handleNativeFileUpload(event) {
  const files = event.target.files;
  if (files.length > 0) {
    const filePaths = Array.from(files).map(file => file.path || file.fullPath || file.name);
    selectedFiles = filePaths;
    updateAttachmentBar();
  }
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

/* ================================================================ */
/*                        Markdown 渲染                              */
/* ================================================================ */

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

function flashCopied(btn, labelEl, okText = '已复制') {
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
function updateScrollBottomBtn() {
  const el = getChatScrollEl();
  const btn = document.getElementById('scrollBottomBtn');
  if (!el || !btn) return;
  btn.classList.toggle('show', !isNearBottom(el, 160));
}
function autoScrollToBottom(force = false) {
  const el = getChatScrollEl();
  if (!el) return;
  if (force || userStickyAtBottom) {
    el.scrollTop = el.scrollHeight;
  }
  updateScrollBottomBtn();
}
function initAutoScroll() {
  const el = getChatScrollEl();
  if (!el) return;
  userStickyAtBottom = true;
  el.addEventListener('scroll', () => {
    userStickyAtBottom = isNearBottom(el);
    updateScrollBottomBtn();
  }, { passive: true });
  const btn = document.getElementById('scrollBottomBtn');
  if (btn) btn.onclick = () => { userStickyAtBottom = true; autoScrollToBottom(true); };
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

/* ================================================================ */
/*                         会话存储层                                 */
/* ================================================================ */
/* 优先走 Rust 后端（持久化到可迁移的数据目录）；非 Tauri 环境降级到    */
/* localStorage，保证开发/浏览态也能用。conversations 始终是内存里的     */
/* 唯一真相，后端按 id 做 upsert / 删除。                              */

const LS_KEY = 'aigo_chat_sessions';
const MAX_CONTEXT_MESSAGES = 24;   // 发送给模型的最多历史条数（含本轮）

let conversations = [];
let currentId = null;
let sending = false;
let archivedCollapsed = true;
let currentStreamId = null;   // 进行中流式请求的 sid（用于停止）
let activeTurn = null;        // 当前回合的控制句柄 { stop }

const SEND_ICON_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
const STOP_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>';

function setComposerSending(on) {
  const btn = document.getElementById('sendBtn');
  if (!btn) return;
  btn.classList.toggle('stopping', on);
  btn.title = on ? '停止生成' : '发送';
  btn.innerHTML = on ? STOP_ICON_SVG : SEND_ICON_SVG;
}

// 发送按钮在生成中变为「停止」
function onSendButton() {
  if (sending) {
    if (activeTurn && typeof activeTurn.stop === 'function') activeTurn.stop();
  } else {
    send();
  }
}

function genId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

function backendInvoke() {
  return getTauriApi().invoke;
}

function normalizeMessage(m) {
  const msg = {
    role: m.role === 'user' ? 'user' : 'assistant',
    content: typeof m.content === 'string' ? m.content : '',
    ts: m.ts || Date.now(),
    error: !!m.error,
  };
  if (m.model) msg.model = m.model;
  if (m.profileId || m.profile_id) msg.profileId = m.profileId || m.profile_id;
  if (Array.isArray(m.toolCalls)) msg.toolCalls = m.toolCalls;
  return msg;
}

function normalizeSession(s) {
  return {
    id: s.id || genId(),
    title: typeof s.title === 'string' ? s.title : '',
    createdAt: s.createdAt || s.created_at || Date.now(),
    updatedAt: s.updatedAt || s.updated_at || s.createdAt || Date.now(),
    archived: !!s.archived,
    pinned: !!s.pinned,
    thinking: !!s.thinking,
    model: typeof s.model === 'string' ? s.model : 'auto',
    system: typeof s.system === 'string' ? s.system : '',
    messages: Array.isArray(s.messages) ? s.messages.map(normalizeMessage) : [],
  };
}

// 落盘前去掉以 `_` 开头的内存态字段（如 _persisted），避免污染存储文件。
function sessionPayload(s) {
  return {
    id: s.id,
    title: s.title || '',
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    archived: !!s.archived,
    pinned: !!s.pinned,
    thinking: !!s.thinking,
    model: s.model || 'auto',
    system: s.system || '',
    messages: (s.messages || []).map(m => {
      const out = {
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.content || '',
        ts: m.ts || Date.now(),
        error: !!m.error,
      };
      if (m.model) out.model = m.model;
      if (m.profileId) out.profileId = m.profileId;
      if (Array.isArray(m.toolCalls) && m.toolCalls.length) out.toolCalls = m.toolCalls;
      return out;
    }),
  };
}

function lsWriteAll() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(conversations.map(sessionPayload))); } catch (e) {}
}

async function storeLoadAll() {
  const invoke = backendInvoke();
  if (invoke) {
    try {
      const arr = await invoke('chat_load_sessions');
      return Array.isArray(arr) ? arr.map(normalizeSession) : [];
    } catch (e) {
      log('加载会话失败: ' + e, true);
    }
  }
  try {
    const arr = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    return Array.isArray(arr) ? arr.map(normalizeSession) : [];
  } catch (e) {
    return [];
  }
}

async function storeSaveSession(session) {
  const invoke = backendInvoke();
  if (invoke) {
    try { await invoke('chat_save_session', { session: sessionPayload(session) }); return; }
    catch (e) { log('保存会话失败: ' + e, true); }
  }
  lsWriteAll();
}

async function storeDeleteSession(id) {
  const invoke = backendInvoke();
  if (invoke) {
    try { await invoke('chat_delete_session', { id }); return; }
    catch (e) { log('删除会话失败: ' + e, true); }
  }
  lsWriteAll();
}

async function storeClearAll() {
  const invoke = backendInvoke();
  if (invoke) {
    try { await invoke('chat_clear_sessions'); return; }
    catch (e) { log('清空会话失败: ' + e, true); }
  }
  try { localStorage.removeItem(LS_KEY); } catch (e) {}
}

/* ================================================================ */
/*                         会话逻辑                                   */
/* ================================================================ */

function currentSession() {
  return conversations.find(c => c.id === currentId) || null;
}

function deriveTitle(text) {
  const firstLine = String(text || '').split('\n').map(s => s.trim()).find(Boolean) || '';
  const clean = firstLine.replace(/\s+/g, ' ').trim();
  if (!clean) return '新对话';
  return clean.length > 40 ? clean.slice(0, 40) + '…' : clean;
}

function relativeTime(ts) {
  const now = Date.now();
  const diff = Math.max(0, now - ts);
  const min = 60 * 1000, hour = 60 * min, day = 24 * hour;
  if (diff < min) return '刚刚';
  if (diff < hour) return Math.floor(diff / min) + ' 分钟前';
  if (diff < day) return Math.floor(diff / hour) + ' 小时前';
  if (diff < 7 * day) return Math.floor(diff / day) + ' 天前';
  const d = new Date(ts);
  const y = d.getFullYear(), m = d.getMonth() + 1, dd = d.getDate();
  const cur = new Date();
  return (y === cur.getFullYear() ? '' : y + '/') + m + '/' + dd;
}

function newConversation(opts = {}) {
  // 若当前已经是一个空白未发消息的会话，直接复用，避免堆叠空对话
  const cur = currentSession();
  if (cur && cur.messages.length === 0 && !cur.archived) {
    currentId = cur.id;
    renderAll();
    if (opts.focus !== false) focusComposer();
    return;
  }
  const s = normalizeSession({ id: genId(), title: '', createdAt: Date.now(), updatedAt: Date.now() });
  conversations.unshift(s);
  currentId = s.id;
  renderAll();
  if (opts.focus !== false) focusComposer();
}

function switchConversation(id) {
  if (id === currentId) return;
  // 离开一个从未发消息的空会话时把它丢弃（除非已归档/已持久化有内容）
  const leaving = currentSession();
  if (leaving && leaving.id !== id && leaving.messages.length === 0 && !leaving._persisted) {
    conversations = conversations.filter(c => c.id !== leaving.id);
  }
  currentId = id;
  userStickyAtBottom = true;
  renderAll();
  autoScrollToBottom(true);
}

function focusComposer() {
  const ta = document.getElementById('prompt');
  if (ta) setTimeout(() => ta.focus(), 0);
}

async function renameConversation(id, title) {
  const s = conversations.find(c => c.id === id);
  if (!s) return;
  const next = (title || '').trim();
  s.title = next || s.title || '新对话';
  s.updatedAt = Date.now();
  await storeSaveSession(s);
  renderSidebar();
  if (id === currentId) renderTopbar();
}

async function toggleArchive(id) {
  const s = conversations.find(c => c.id === id);
  if (!s) return;
  s.archived = !s.archived;
  s.updatedAt = Date.now();
  if (s.archived) { s.pinned = false; archivedCollapsed = false; }
  await storeSaveSession(s);
  renderAll();
}

async function togglePin(id) {
  const s = conversations.find(c => c.id === id);
  if (!s) return;
  s.pinned = !s.pinned;
  if (s.pinned) s.archived = false;
  await storeSaveSession(s);
  renderAll();
  toast(s.pinned ? '已置顶' : '已取消置顶');
}

// 导出当前对话为 Markdown，复制到剪贴板（不依赖文件系统插件，最稳）
async function exportConversationMarkdown() {
  const s = currentSession();
  if (!s || s.messages.length === 0) { toast('当前对话还没有内容'); return; }
  const lines = [];
  lines.push('# ' + (s.title || '对话'));
  lines.push('');
  if (s.system && s.system.trim()) {
    lines.push('> 系统提示词：' + s.system.trim().replace(/\n/g, ' '));
    lines.push('');
  }
  s.messages.forEach(m => {
    if (m.error) return;
    if (m.role === 'user') {
      lines.push('## 🧑 我');
    } else {
      lines.push('## 🤖 AI' + (m.model ? '（' + m.model + '）' : ''));
    }
    lines.push('');
    lines.push(m.content || '');
    lines.push('');
  });
  const md = lines.join('\n');
  const ok = await copyToClipboard(md);
  toast(ok ? '已复制为 Markdown' : '复制失败');
}

// 删除单条消息：删用户消息时连带其下一条回答一起删
async function deleteMessage(msg) {
  const s = currentSession();
  if (!s) return;
  const idx = s.messages.indexOf(msg);
  if (idx < 0) return;
  let removeCount = 1;
  if (msg.role === 'user' && s.messages[idx + 1] && s.messages[idx + 1].role === 'assistant') {
    removeCount = 2;
  }
  s.messages.splice(idx, removeCount);
  s.updatedAt = Date.now();
  await storeSaveSession(s);
  renderConversation();
  renderSidebar();
  renderTopbar();
}

// 编辑某条用户消息并基于它重新发送：其后的消息（旧回答/后续轮次）会被替换
async function editUserMessage(msg) {
  if (sending) return;
  const s = currentSession();
  if (!s) return;
  const idx = s.messages.indexOf(msg);
  if (idx < 0) return;
  const val = await promptModal(
    '编辑并重新发送',
    '修改后会基于这条消息重新生成回答，其后的消息将被替换。Ctrl/Cmd + Enter 保存。',
    msg.content || ''
  );
  if (val === null) return;
  const text = val.trim();
  if (!text) return;
  msg.content = text;
  s.messages.splice(idx + 1);
  if (idx === 0) s.title = deriveTitle(text);
  s.updatedAt = Date.now();
  await storeSaveSession(s);
  renderConversation();
  renderSidebar();
  renderTopbar();
  await runAssistantTurn(s, null);
}

async function deleteConversation(id) {
  const ok = await confirmDialog('删除这个对话？', '删除后无法恢复。');
  if (!ok) return;
  const wasCurrent = id === currentId;
  conversations = conversations.filter(c => c.id !== id);
  await storeDeleteSession(id);
  if (wasCurrent) {
    const next = conversations.find(c => !c.archived) || conversations[0];
    if (next) {
      currentId = next.id;
    } else {
      newConversation({ focus: false });
      return;
    }
  }
  renderAll();
}

async function clearAllConversations() {
  const ok = await confirmDialog('清空全部对话历史？', '所有进行中与已归档的对话都会被永久删除。');
  if (!ok) return;
  conversations = [];
  await storeClearAll();
  newConversation({ focus: false });
}

/* ================================================================ */
/*                         自定义确认弹窗                              */
/* ================================================================ */

function confirmDialog(title, message) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML =
      '<div class="confirm-box" role="dialog" aria-modal="true">' +
        '<div class="confirm-title"></div>' +
        '<div class="confirm-msg"></div>' +
        '<div class="confirm-actions">' +
          '<button type="button" class="confirm-btn cancel">取消</button>' +
          '<button type="button" class="confirm-btn ok">确认</button>' +
        '</div>' +
      '</div>';
    overlay.querySelector('.confirm-title').textContent = title || '确认操作';
    overlay.querySelector('.confirm-msg').textContent = message || '';
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('show'));

    const close = (val) => {
      overlay.classList.remove('show');
      setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 180);
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Enter') close(true);
    };
    overlay.querySelector('.cancel').onclick = () => close(false);
    overlay.querySelector('.ok').onclick = () => close(true);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
    document.addEventListener('keydown', onKey);
    setTimeout(() => { const ok = overlay.querySelector('.ok'); if (ok) ok.focus(); }, 30);
  });
}

// 多行输入弹窗（系统提示词等）。返回输入字符串；取消返回 null。
function promptModal(title, message, initialValue, placeholder) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML =
      '<div class="confirm-box modal-box" role="dialog" aria-modal="true">' +
        '<div class="confirm-title"></div>' +
        '<div class="confirm-msg"></div>' +
        '<textarea class="modal-textarea"></textarea>' +
        '<div class="confirm-actions">' +
          '<button type="button" class="confirm-btn cancel">取消</button>' +
          '<button type="button" class="confirm-btn primary ok">保存</button>' +
        '</div>' +
      '</div>';
    overlay.querySelector('.confirm-title').textContent = title || '';
    const msgEl = overlay.querySelector('.confirm-msg');
    if (message) msgEl.textContent = message; else msgEl.style.display = 'none';
    const ta = overlay.querySelector('.modal-textarea');
    ta.value = initialValue || '';
    if (placeholder) ta.placeholder = placeholder;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('show'));

    const close = (val) => {
      overlay.classList.remove('show');
      setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 180);
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) close(ta.value);
    };
    overlay.querySelector('.cancel').onclick = () => close(null);
    overlay.querySelector('.ok').onclick = () => close(ta.value);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });
    document.addEventListener('keydown', onKey);
    setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }, 30);
  });
}

let toastTimer = null;
function toast(message) {
  let el = document.getElementById('aigoToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'aigoToast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  requestAnimationFrame(() => el.classList.add('show'));
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); }, 2200);
}

async function editSystemPrompt() {
  const s = currentSession();
  if (!s) return;
  const val = await promptModal(
    '系统提示词 / 角色设定',
    '为本对话设定 AI 的身份、风格或约束（留空则不使用）。Ctrl/Cmd + Enter 保存。',
    s.system || '',
    '例如：你是一名资深后端工程师，回答简洁、给可运行示例…'
  );
  if (val === null) return;
  s.system = val.trim();
  s.updatedAt = Date.now();
  await storeSaveSession(s);
  renderTopbar();
  toast(s.system ? '已更新系统提示词' : '已清除系统提示词');
}

/* ================================================================ */
/*                         侧栏渲染                                   */
/* ================================================================ */

const ICON_RENAME = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
const ICON_ARCHIVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>';
const ICON_UNARCHIVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><path d="M12 17V11"/><polyline points="9 14 12 11 15 14"/></svg>';
const ICON_DELETE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
const ICON_PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14l-1.7-2.5a2 2 0 0 1-.3-1V5a1 1 0 0 1 1-1h.5a1 1 0 0 0 0-2H5.5a1 1 0 0 0 0 2H6a1 1 0 0 1 1 1v8.5a2 2 0 0 1-.3 1L5 17z"/></svg>';
const ICON_EXPORT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
const ICON_SYSTEM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v1a3 3 0 0 0 0 6 3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0 0-6V5a3 3 0 0 0-3-3z"/></svg>';
const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';

function matchesQuery(s, q) {
  if (!q) return true;
  const hay = (s.title + ' ' + s.messages.map(m => m.content).join(' ')).toLowerCase();
  return hay.includes(q);
}

function buildConvItem(s) {
  const item = document.createElement('div');
  item.className = 'conv-item' + (s.id === currentId ? ' active' : '') + (s.archived ? ' archived' : '') + (s.pinned ? ' pinned' : '');
  item.dataset.id = s.id;

  const dot = document.createElement('span');
  dot.className = 'conv-item-dot';

  const body = document.createElement('div');
  body.className = 'conv-item-body';
  const title = document.createElement('div');
  title.className = 'conv-item-title';
  title.textContent = s.title || (s.messages.length ? deriveTitle(s.messages[0].content) : '新对话');
  const meta = document.createElement('div');
  meta.className = 'conv-item-meta';
  const count = s.messages.filter(m => m.role === 'user').length;
  meta.textContent = relativeTime(s.updatedAt) + (count ? ' · ' + count + ' 问' : ' · 空对话');
  body.appendChild(title);
  body.appendChild(meta);

  const actions = document.createElement('div');
  actions.className = 'conv-item-actions';

  const renameBtn = document.createElement('button');
  renameBtn.className = 'mini-btn';
  renameBtn.title = '重命名';
  renameBtn.innerHTML = ICON_RENAME;
  renameBtn.onclick = (e) => { e.stopPropagation(); startInlineRename(item, s); };

  const pinBtn = document.createElement('button');
  pinBtn.className = 'mini-btn' + (s.pinned ? ' active' : '');
  pinBtn.title = s.pinned ? '取消置顶' : '置顶';
  pinBtn.innerHTML = ICON_PIN;
  pinBtn.onclick = (e) => { e.stopPropagation(); togglePin(s.id); };

  const archBtn = document.createElement('button');
  archBtn.className = 'mini-btn';
  archBtn.title = s.archived ? '取消归档' : '归档';
  archBtn.innerHTML = s.archived ? ICON_UNARCHIVE : ICON_ARCHIVE;
  archBtn.onclick = (e) => { e.stopPropagation(); toggleArchive(s.id); };

  const delBtn = document.createElement('button');
  delBtn.className = 'mini-btn danger';
  delBtn.title = '删除';
  delBtn.innerHTML = ICON_DELETE;
  delBtn.onclick = (e) => { e.stopPropagation(); deleteConversation(s.id); };

  actions.appendChild(renameBtn);
  if (!s.archived) actions.appendChild(pinBtn);
  actions.appendChild(archBtn);
  actions.appendChild(delBtn);

  item.appendChild(dot);
  item.appendChild(body);
  item.appendChild(actions);

  item.onclick = () => switchConversation(s.id);
  return item;
}

function startInlineRename(item, s) {
  const body = item.querySelector('.conv-item-body');
  if (!body) return;
  const titleEl = body.querySelector('.conv-item-title');
  const input = document.createElement('input');
  input.className = 'conv-rename-input';
  input.value = s.title || titleEl.textContent;
  input.maxLength = 80;
  body.replaceChild(input, titleEl);
  input.focus();
  input.select();
  let done = false;
  const commit = (save) => {
    if (done) return;
    done = true;
    if (save) renameConversation(s.id, input.value);
    else renderSidebar();
  };
  input.onclick = (e) => e.stopPropagation();
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commit(true); }
    if (e.key === 'Escape') { e.preventDefault(); commit(false); }
  };
  input.onblur = () => commit(true);
}

function renderSidebar() {
  const list = document.getElementById('convList');
  if (!list) return;
  const q = (document.getElementById('convSearch')?.value || '').trim().toLowerCase();

  const byRecent = (a, b) => b.updatedAt - a.updatedAt;
  const pinned = conversations.filter(c => !c.archived && c.pinned && matchesQuery(c, q)).sort(byRecent);
  const active = conversations.filter(c => !c.archived && !c.pinned && matchesQuery(c, q)).sort(byRecent);
  const archived = conversations.filter(c => c.archived && matchesQuery(c, q)).sort(byRecent);

  list.innerHTML = '';

  if (pinned.length === 0 && active.length === 0 && archived.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'conv-empty';
    empty.textContent = q ? '没有匹配的对话' : '还没有对话，点击「新建对话」开始吧。';
    list.appendChild(empty);
  }

  if (pinned.length) {
    const label = document.createElement('div');
    label.className = 'conv-group-label';
    label.innerHTML = '<span>置顶</span>';
    list.appendChild(label);
    pinned.forEach(s => list.appendChild(buildConvItem(s)));
    if (active.length) {
      const lab2 = document.createElement('div');
      lab2.className = 'conv-group-label';
      lab2.innerHTML = '<span>全部对话</span>';
      list.appendChild(lab2);
    }
  }

  active.forEach(s => list.appendChild(buildConvItem(s)));

  if (archived.length) {
    const label = document.createElement('div');
    label.className = 'conv-group-label clickable' + (archivedCollapsed ? ' collapsed' : '');
    label.innerHTML =
      '<span class="arch-chev"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg></span>' +
      '<span>已归档</span>' +
      '<span class="arch-count">' + archived.length + '</span>';
    label.onclick = () => { archivedCollapsed = !archivedCollapsed; renderSidebar(); };
    list.appendChild(label);
    if (!archivedCollapsed) {
      archived.forEach(s => list.appendChild(buildConvItem(s)));
    }
  }

  const pill = document.getElementById('convCountPill');
  if (pill) pill.textContent = String(conversations.length);
}

/* ================================================================ */
/*                         顶栏渲染 + 菜单                            */
/* ================================================================ */

function renderTopbar() {
  const s = currentSession();
  const titleEl = document.getElementById('topbarTitle');
  const subEl = document.getElementById('topbarSub');
  const badge = document.getElementById('archivedBadge');
  const sysBadge = document.getElementById('systemBadge');
  if (!s) return;

  const title = s.title || (s.messages.length ? deriveTitle(s.messages[0].content) : '新对话');
  if (titleEl) titleEl.textContent = title;

  if (subEl) {
    if (s.messages.length === 0) {
      subEl.textContent = '发送第一条消息开始对话';
    } else {
      const qa = s.messages.filter(m => m.role === 'user').length;
      subEl.textContent = qa + ' 轮 · 更新于 ' + relativeTime(s.updatedAt);
    }
  }
  if (badge) badge.style.display = s.archived ? 'inline-flex' : 'none';
  if (sysBadge) sysBadge.style.display = (s.system && s.system.trim()) ? 'inline-flex' : 'none';
}

function buildTopbarMenu() {
  const menu = document.getElementById('topbarMenu');
  if (!menu) return;
  const s = currentSession();
  menu.style.right = '0';
  menu.style.top = 'calc(100% + 8px)';
  menu.innerHTML = '';

  const mk = (label, icon, cls, fn) => {
    const it = document.createElement('div');
    it.className = 'popover-item' + (cls ? ' ' + cls : '');
    it.innerHTML = icon + '<span>' + label + '</span>';
    it.onclick = () => { closeTopbarMenu(); fn(); };
    return it;
  };

  menu.appendChild(mk('重命名对话', ICON_RENAME, '', () => startTopbarRename()));
  menu.appendChild(mk(s && s.system && s.system.trim() ? '编辑系统提示词' : '设置系统提示词', ICON_SYSTEM, '', () => editSystemPrompt()));
  if (s) {
    menu.appendChild(mk(s.pinned ? '取消置顶' : '置顶对话', ICON_PIN, '', () => togglePin(s.id)));
    menu.appendChild(mk(s.archived ? '取消归档' : '归档对话', s.archived ? ICON_UNARCHIVE : ICON_ARCHIVE, '', () => toggleArchive(s.id)));
  }
  menu.appendChild(mk('复制为 Markdown', ICON_EXPORT, '', () => exportConversationMarkdown()));
  const sep = document.createElement('div');
  sep.className = 'popover-sep';
  menu.appendChild(sep);
  if (s) menu.appendChild(mk('删除对话', ICON_DELETE, 'danger', () => deleteConversation(s.id)));
  menu.appendChild(mk('清空全部历史', ICON_DELETE, 'danger', () => clearAllConversations()));
}

function openTopbarMenu() {
  buildTopbarMenu();
  const menu = document.getElementById('topbarMenu');
  if (menu) menu.classList.add('show');
}
function closeTopbarMenu() {
  const menu = document.getElementById('topbarMenu');
  if (menu) menu.classList.remove('show');
}
function toggleTopbarMenu() {
  const menu = document.getElementById('topbarMenu');
  if (!menu) return;
  if (menu.classList.contains('show')) closeTopbarMenu();
  else openTopbarMenu();
}

function startTopbarRename() {
  const wrap = document.querySelector('.topbar-titlewrap');
  const titleEl = document.getElementById('topbarTitle');
  const s = currentSession();
  if (!wrap || !titleEl || !s) return;
  if (wrap.querySelector('.topbar-title-input')) return;
  const input = document.createElement('input');
  input.className = 'topbar-title-input';
  input.value = s.title || titleEl.textContent;
  input.maxLength = 80;
  titleEl.style.display = 'none';
  wrap.insertBefore(input, titleEl);
  input.focus();
  input.select();
  let done = false;
  const commit = (save) => {
    if (done) return;
    done = true;
    if (save) renameConversation(s.id, input.value);
    if (input.parentNode) input.parentNode.removeChild(input);
    titleEl.style.display = '';
    renderTopbar();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(true); }
    if (e.key === 'Escape') { e.preventDefault(); commit(false); }
  };
  input.onblur = () => commit(true);
}

/* ================================================================ */
/*                         消息渲染                                   */
/* ================================================================ */

const SUGGESTIONS = [
  { icon: '💡', title: '解释一段代码', text: '帮我解释下面这段代码的作用：\n' },
  { icon: '🛠️', title: '写一个函数', text: '用 JavaScript 写一个防抖（debounce）函数，并给出用法示例。' },
  { icon: '🗄️', title: '优化 SQL', text: '帮我优化这条 SQL，并解释为什么：\nSELECT * FROM orders WHERE status = 1;' },
  { icon: '✍️', title: '润色文字', text: '帮我把下面这段话润色得更专业：\n' },
];

function renderEmptyState(container) {
  const wrap = document.createElement('div');
  wrap.className = 'empty-state';

  const logo = document.createElement('div');
  logo.className = 'empty-logo';
  logo.textContent = '✦';

  const title = document.createElement('div');
  title.className = 'empty-title';
  title.textContent = '开始一段新的对话';

  const sub = document.createElement('div');
  sub.className = 'empty-sub';
  sub.textContent = '我会记住本次对话的上下文，支持多轮追问。试试下面的示例，或直接在下方输入你的问题。';

  const grid = document.createElement('div');
  grid.className = 'empty-suggestions';
  SUGGESTIONS.forEach(sg => {
    const card = document.createElement('div');
    card.className = 'suggestion-card';
    card.innerHTML = '<div class="sc-title"><span>' + sg.icon + '</span>' + escapeHtml(sg.title) + '</div>' +
      '<div class="sc-desc">' + escapeHtml(sg.text.split('\n')[0]) + '</div>';
    card.onclick = () => {
      const ta = document.getElementById('prompt');
      if (ta) {
        ta.value = sg.text;
        ta.focus();
        ta.style.height = 'auto';
        ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    };
    grid.appendChild(card);
  });

  wrap.appendChild(logo);
  wrap.appendChild(title);
  wrap.appendChild(sub);
  wrap.appendChild(grid);
  container.appendChild(wrap);
}

function renderUserMessage(container, msg) {
  const el = document.createElement('div');
  el.className = 'msg user';
  const content = document.createElement('div');
  content.className = 'msg-content';
  content.textContent = msg.content;
  el.appendChild(content);
  const actions = addCopyActionRow(el, () => msg.content);
  actions.appendChild(makeMsgActionButton('编辑', ICON_EDIT, '编辑并重新发送', () => editUserMessage(msg)));
  actions.appendChild(makeMsgActionButton('删除', ICON_DELETE, '删除这条消息', () => deleteMessage(msg)));
  container.appendChild(el);
  return el;
}

function renderAiMessage(container, msg, opts = {}) {
  const el = document.createElement('div');
  el.className = 'msg ai' + (msg.error ? ' error' : '');
  if (!msg.error && msg.reasoning && opts.thinking) {
    el.appendChild(buildThinkingBlock(msg.reasoning, { open: false }));
  }
  if (!msg.error && Array.isArray(msg.toolCalls) && msg.toolCalls.length) {
    msg.toolCalls.forEach(call => {
      el.appendChild(buildAgentToolBlock(call.request || {}, call.decision || {}, {
        result: call.result,
        status: call.status || (call.result && call.result.ok ? 'done' : 'error'),
        history: true
      }).block);
    });
  }
  const msgContent = document.createElement('div');
  msgContent.className = 'msg-content';
  const inner = document.createElement('div');
  inner.className = 'ai-content';
  inner.dataset.raw = msg.content || '';
  if (msg.error) {
    inner.dataset.md = '0';
    inner.textContent = msg.content || '';
  } else {
    paintAiContent(inner);
  }
  msgContent.appendChild(inner);
  el.appendChild(msgContent);
  if (msg.error) {
    addCopyActionRow(el, () => inner.dataset.raw);
  } else {
    const actions = addAiActionRow(el, inner);
    if (msg.model) actions.insertBefore(makeModelLabel(msg.model), actions.firstChild);
    actions.appendChild(makeMsgActionButton('删除', ICON_DELETE, '删除这条消息', () => deleteMessage(msg)));
    if (opts.regenerate) actions.appendChild(makeRegenerateButton());
  }
  container.appendChild(el);
  return el;
}

function renderConversation() {
  const messages = document.getElementById('messages');
  if (!messages) return;
  messages.innerHTML = '';
  const s = currentSession();
  if (!s || s.messages.length === 0) {
    renderEmptyState(messages);
    return;
  }
  const lastIdx = s.messages.length - 1;
  s.messages.forEach((m, idx) => {
    if (m.role === 'user') renderUserMessage(messages, m);
    else renderAiMessage(messages, m, { regenerate: idx === lastIdx && !sending, thinking: !!s.thinking });
  });
}

function renderAll() {
  renderSidebar();
  renderTopbar();
  renderConversation();
  updateModelChip();
  updateThinkToggle();
}

/* ================================================================ */
/*                            发送                                   */
/* ================================================================ */

const REFRESH_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>';

function makeMsgActionButton(text, svg, title, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-action-btn';
  btn.title = title || text;
  const icon = document.createElement('span');
  icon.innerHTML = svg;
  const label = document.createElement('span');
  label.textContent = text;
  btn.appendChild(icon);
  btn.appendChild(label);
  btn.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  return btn;
}

function makeRegenerateButton() {
  const b = makeMsgActionButton('重新生成', REFRESH_ICON_SVG, '基于上文重新生成这条回答', () => regenerate());
  b.classList.add('regen');
  return b;
}
function makeRetryButton() {
  const b = makeMsgActionButton('重试', REFRESH_ICON_SVG, '重新发送上一条消息', () => regenerate());
  b.classList.add('regen');
  return b;
}

// 只让"最新一条"回答带重新生成按钮，避免历史回答上残留误导性的按钮
function stripRegenerateButtons() {
  const msgsEl = document.getElementById('messages');
  if (msgsEl) msgsEl.querySelectorAll('.msg-action-btn.regen').forEach(b => b.remove());
}

function makeModelLabel(name) {
  const span = document.createElement('span');
  span.className = 'msg-model';
  span.textContent = name;
  span.title = '回答模型';
  return span;
}

// 思考过程折叠块。live=true 时显示加载态并默认展开（流式中），否则默认折叠。
function buildThinkingBlock(text, opts = {}) {
  const block = document.createElement('div');
  block.className = 'thinking-block' + (opts.open ? ' open' : '');

  const head = document.createElement('div');
  head.className = 'thinking-head';
  const headLabel = opts.live ? '思考中…' : '思考过程';
  const lead = opts.live
    ? '<span class="thinking-dot-spin"></span>'
    : '<span class="think-ico">💭</span>';
  head.innerHTML = lead + '<span>' + headLabel + '</span><span class="thinking-chev">▾</span>';

  const body = document.createElement('div');
  body.className = 'thinking-body';
  body.textContent = text || '';

  head.onclick = () => block.classList.toggle('open');
  block.appendChild(head);
  block.appendChild(body);
  return block;
}

const AGENT_MAX_TOOL_ROUNDS = 6;
const agentSessionTrust = new Map(); // sessionId -> Set<trustKey>

function agentToolLabel(tool) {
  const map = {
    list_dir: '列目录',
    read_file: '读文件',
    write_file: '写文件',
    run_command: '执行命令',
    mcp_call: 'MCP 工具'
  };
  return map[tool] || tool || '工具';
}

function agentToolSummary(request, decision) {
  if (decision && decision.summary) return decision.summary;
  const args = (request && request.args) || {};
  if (request.tool === 'run_command') return '执行命令 ' + (args.command || '');
  if (request.tool === 'write_file') return '写入文件 ' + (args.path || '');
  if (request.tool === 'read_file') return '读取文件 ' + (args.path || '');
  if (request.tool === 'list_dir') return '列出目录 ' + (args.path || '');
  if (request.tool === 'mcp_call') return '调用 MCP 工具 ' + (args.server_id || '') + ' / ' + (args.tool_name || '');
  return agentToolLabel(request.tool);
}

function agentTrustSet(sessionId) {
  const key = sessionId || 'global';
  if (!agentSessionTrust.has(key)) agentSessionTrust.set(key, new Set());
  return agentSessionTrust.get(key);
}

function formatAgentJson(value) {
  try {
    return JSON.stringify(value || {}, null, 2);
  } catch (_) {
    return String(value || '');
  }
}

function compactAgentOutput(text, maxLen = 1800) {
  const s = String(text || '');
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + '\n...[truncated in chat]';
}

function buildAgentToolBlock(request, decision, opts = {}) {
  const block = document.createElement('div');
  block.className = 'agent-tool-block ' + (opts.status || 'pending');

  const head = document.createElement('div');
  head.className = 'agent-tool-head';
  const title = document.createElement('div');
  title.className = 'agent-tool-title';
  title.textContent = agentToolLabel(request.tool);
  const risk = document.createElement('span');
  risk.className = 'agent-tool-risk risk-' + ((decision && decision.risk_level) || 'low');
  risk.textContent = (decision && decision.risk_level === 'high') ? '高风险' : '低风险';
  head.appendChild(title);
  head.appendChild(risk);

  const body = document.createElement('div');
  body.className = 'agent-tool-body';
  const summary = document.createElement('div');
  summary.className = 'agent-tool-summary';
  summary.textContent = agentToolSummary(request, decision);
  const reason = document.createElement('div');
  reason.className = 'agent-tool-reason';
  reason.textContent = request.reason || (decision && decision.reason) || '';
  const args = document.createElement('pre');
  args.className = 'agent-tool-args';
  args.textContent = formatAgentJson(request.args);
  const output = document.createElement('pre');
  output.className = 'agent-tool-output';
  output.style.display = opts.result ? 'block' : 'none';
  if (opts.result) output.textContent = compactAgentOutput(opts.result.output || opts.result.error || '');

  const actions = document.createElement('div');
  actions.className = 'agent-tool-actions';
  body.appendChild(summary);
  if (reason.textContent) body.appendChild(reason);
  body.appendChild(args);
  body.appendChild(output);
  body.appendChild(actions);
  block.appendChild(head);
  block.appendChild(body);

  function setStatus(status, label) {
    block.className = 'agent-tool-block ' + status;
    if (label) summary.textContent = label;
  }

  function setResult(result) {
    output.style.display = 'block';
    output.textContent = compactAgentOutput((result && (result.output || result.error)) || '');
    setStatus(result && result.ok ? 'done' : 'error', result && result.ok ? '工具执行完成' : '工具执行失败');
  }

  function waitForApproval(actionPairs) {
    actions.innerHTML = '';
    const pairs = actionPairs || [
      ['allow', '执行一次'],
      ['session', '本次信任'],
      ['permanent', '永久信任'],
      ['deny', '拒绝']
    ];
    return new Promise(resolve => {
      pairs.forEach(pair => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'agent-tool-btn ' + pair[0];
        btn.textContent = pair[1];
        btn.onclick = () => {
          actions.innerHTML = '';
          resolve(pair[0]);
        };
        actions.appendChild(btn);
      });
    });
  }

  return { block, setStatus, setResult, waitForApproval };
}

function formatToolResultForModel(request, result) {
  return '[AI Go 工具执行结果]\n'
    + 'tool: ' + (request.tool || '') + '\n'
    + 'args: ' + formatAgentJson(request.args) + '\n'
    + 'ok: ' + (!!(result && result.ok)) + '\n'
    + 'truncated: ' + (!!(result && result.truncated)) + '\n'
    + 'output:\n' + compactAgentOutput(result && (result.output || result.error), 6000);
}

async function executeAgentToolWithPolicy(invoke, request, decision, sessionId, aiEl, toolCalls) {
  const trustKey = (decision && decision.trust_key) || '';
  // “本次信任”仅在 session_trust_first 模式下生效；其余模式每次都需确认。
  const sessionTrustAllowed = !!(decision && decision.session_trust_allowed);
  const sessionTrusted = sessionTrustAllowed && trustKey && agentTrustSet(sessionId).has(trustKey);
  let action = null;

  const view = buildAgentToolBlock(request, decision, { status: 'pending' });
  const contentMsg = aiEl.querySelector('.msg-content');
  aiEl.insertBefore(view.block, contentMsg || null);
  autoScrollToBottom();

  if (decision && decision.blocked) {
    const result = { ok: false, output: '', error: decision.reason || '工具调用被拦截', truncated: false, meta: {} };
    view.setResult(result);
    toolCalls.push({ request, decision, result, status: 'blocked' });
    return result;
  }

  if ((decision && decision.allowed) || sessionTrusted) {
    action = sessionTrusted ? 'session' : 'auto';
    view.setStatus('running', '已按信任策略自动执行…');
  } else {
    view.setStatus('pending', '等待确认：' + agentToolSummary(request, decision));
    const approvalActions = sessionTrustAllowed
      ? [['allow', '执行一次'], ['session', '本次信任'], ['permanent', '永久信任'], ['deny', '拒绝']]
      : [['allow', '执行一次'], ['permanent', '永久信任'], ['deny', '拒绝']];
    action = await view.waitForApproval(approvalActions);
    if (action === 'deny') {
      const result = { ok: false, output: '', error: '用户拒绝执行该工具调用', truncated: false, meta: {} };
      view.setResult(result);
      toolCalls.push({ request, decision, result, status: 'denied' });
      return result;
    }
    if (action === 'session' && sessionTrustAllowed && trustKey) agentTrustSet(sessionId).add(trustKey);
    view.setStatus('running', '工具执行中…');
  }

  try {
    const approval = {
      approved: action !== 'auto',
      remember: action === 'permanent'
    };
    const result = await invoke('agent_execute_tool', { request, approval });
    view.setResult(result);
    toolCalls.push({ request, decision, result, status: result && result.ok ? 'done' : 'error' });
    return result;
  } catch (e) {
    const result = { ok: false, output: '', error: String(e && e.message ? e.message : e), truncated: false, meta: {} };
    view.setResult(result);
    toolCalls.push({ request, decision, result, status: 'error' });
    return result;
  }
}

function updateThinkToggle() {
  const btn = document.getElementById('thinkToggle');
  if (!btn) return;
  const s = currentSession();
  const on = !!(s && s.thinking);
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.title = on
    ? '思考模式已开：显示模型推理过程（需模型支持，如 deepseek-reasoner）'
    : '思考模式已关，点此开启（显示模型推理过程，需模型支持）';
}

async function toggleThinking() {
  const s = currentSession();
  if (!s) return;
  s.thinking = !s.thinking;
  await storeSaveSession(s);
  updateThinkToggle();
  // 生成中不重画，避免销毁正在流式的气泡；本回合结束会自动重画
  if (!sending) renderConversation();
}

// 构造给模型的消息：截断到窗口大小，并保证以 user 开头（部分兼容端点要求）。
// lastUserOverride 用于把"含文件路径"的版本作为最后一条 user 内容下发。
function buildApiMessages(session, lastUserOverride) {
  const usable = session.messages.filter(m => !m.error && m.content);
  const tail = usable.slice(-MAX_CONTEXT_MESSAGES);
  while (tail.length && tail[0].role !== 'user') tail.shift();
  const arr = tail.map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content }));
  if (lastUserOverride && arr.length && arr[arr.length - 1].role === 'user') {
    arr[arr.length - 1].content = lastUserOverride;
  }
  return arr;
}

// 真正发起一轮"助手回答"：构造请求 → 占位骨架 → 调用 → 流式呈现 → 持久化。
// send() 与 regenerate() 共用此函数。调用前会话末尾应为一条待回答的 user 消息。
async function runAssistantTurn(session, lastUserOverride) {
  if (sending) return;
  const messages = document.getElementById('messages');
  const sessionId = session.id;

  stripRegenerateButtons();

  const ai = document.createElement('div');
  ai.className = 'msg ai';
  if (messages) messages.appendChild(ai);

  const thinking = document.createElement('div');
  thinking.className = 'msg-content thinking-indicator';
  thinking.innerHTML = '<span class="thinking-spinner"></span><span class="thinking-text">AI 正在思考…</span>';
  ai.appendChild(thinking);
  userStickyAtBottom = true;
  autoScrollToBottom(true);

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
      innerContent.dataset.md = '0'; // 流式期间按纯文本显示，结束后整体转 Markdown，避免半截语法抖动
      msgContent.appendChild(innerContent);
      aiContentDiv = innerContent;
    }
    return aiContentDiv;
  }
  function setStreamText(text) {
    const el = ensureAiContent();
    el.dataset.raw = text;
    el.textContent = text;
    autoScrollToBottom();
  }

  let reasoningAcc = '';
  let liveThinkBody = null;
  function ensureLiveThinking() {
    if (!liveThinkBody) {
      if (thinking && thinking.parentNode) thinking.parentNode.removeChild(thinking);
      const block = buildThinkingBlock('', { open: true, live: true });
      const contentMsg = aiContentDiv ? aiContentDiv.closest('.msg-content') : null;
      ai.insertBefore(block, contentMsg); // contentMsg 为 null 时等价 append，保证思考块在正文之上
      liveThinkBody = block.querySelector('.thinking-body');
    }
    return liveThinkBody;
  }
  function setLiveThinking(text) {
    const el = ensureLiveThinking();
    el.textContent = text;
    autoScrollToBottom();
  }

  let simulateAbort = false;
  async function simulateTyping(text) {
    const full = text || '(无回复)';
    const chars = Array.from(full);
    const chunkSize = Math.max(1, Math.floor(chars.length / 80));
    let i = 0;
    while (i < chars.length) {
      if (simulateAbort) { setStreamText(full); break; }
      const end = Math.min(chars.length, i + chunkSize);
      setStreamText(chars.slice(0, end).join(''));
      i = end;
      if (i < chars.length) await new Promise(r => setTimeout(r, 16));
    }
  }

  const stillCurrent = () => currentId === sessionId;
  const { invoke, tauri } = getTauriApi();
  const ChannelCtor = (tauri && tauri.core && typeof tauri.core.Channel === 'function') ? tauri.core.Channel : null;

  const apiMessages = buildApiMessages(session, lastUserOverride);
  const workingMessages = apiMessages.slice();
  const preferred = (session.model && session.model !== 'auto') ? session.model : null;
  const system = (session.system && session.system.trim()) ? session.system : null;

  currentStreamId = null;
  activeTurn = {
    stop: () => {
      simulateAbort = true;
      if (currentStreamId && invoke) {
        try { invoke('agent_stop_stream', { sid: currentStreamId }); } catch (_) {}
      }
    }
  };

  sending = true;
  setComposerSending(true);

  let reply = '';
  let profileId = '';
  let failed = null;
  const toolCalls = [];

  try {
    if (typeof invoke !== 'function') throw new Error('Tauri invoke 不可用');

    if (ChannelCtor) {
      for (let round = 0; round < AGENT_MAX_TOOL_ROUNDS; round += 1) {
        if (simulateAbort) {
          reply = reply || '已停止生成。';
          break;
        }
        const streamId = genId();
        currentStreamId = streamId;
        let acc = '';
        let pendingTool = null;
        let pendingDecision = null;
        const ch = new ChannelCtor();
        ch.onmessage = (ev) => {
          if (!ev) return;
          if (ev.event === 'start') {
            acc = '';
            if (round === 0) reasoningAcc = '';
            if (stillCurrent()) {
              // 工具续轮先显示短状态，避免把上一轮工具 JSON 残留在气泡里
              setStreamText(round === 0 ? '' : 'AI 正在根据工具结果继续处理…');
              if (liveThinkBody && round === 0) liveThinkBody.textContent = '';
            }
          } else if (ev.event === 'delta') {
            // 已识别到工具请求后不再把原始 JSON 刷进气泡，减少闪烁
            if (pendingTool) return;
            acc += (ev.data && ev.data.text) || '';
            if (stillCurrent()) setStreamText(acc);
          } else if (ev.event === 'reasoning') {
            reasoningAcc += (ev.data && ev.data.text) || '';
            if (stillCurrent() && session.thinking) setLiveThinking(reasoningAcc);
          } else if (ev.event === 'tool_request' || ev.event === 'toolrequest') {
            pendingTool = ev.data && ev.data.request;
            pendingDecision = ev.data && ev.data.decision;
            if (stillCurrent()) {
              setStreamText('AI 请求执行工具：' + agentToolSummary(pendingTool || {}, pendingDecision || {}));
            }
          }
        };

        const result = await invoke('agent_run_turn', {
          messages: workingMessages,
          system,
          profile: preferred,
          sid: streamId,
          channel: ch
        });
        if (simulateAbort) {
          reply = (result && result.reply) || acc || reply || '已停止生成。';
          break;
        }
        reply = (result && result.reply) || acc;
        profileId = (result && (result.profile_id || result.profileId)) || profileId || '';
        pendingTool = pendingTool || (result && (result.tool_request || result.toolRequest));

        if (!pendingTool) {
          break;
        }

        if (!pendingDecision) {
          try {
            pendingDecision = await invoke('agent_assess_tool_request', { request: pendingTool, sessionId });
          } catch (e) {
            pendingDecision = {
              allowed: false,
              needs_approval: false,
              blocked: true,
              risk_level: 'high',
              reason: String(e && e.message ? e.message : e),
              summary: agentToolSummary(pendingTool, null),
              trust_key: '',
              session_trust_allowed: false
            };
          }
        }

        const toolResult = await executeAgentToolWithPolicy(
          invoke,
          pendingTool,
          pendingDecision,
          sessionId,
          ai,
          toolCalls
        );
        if (simulateAbort) {
          reply = '已停止生成。';
          break;
        }
        // 回喂模型时保留完整工具调用 JSON；界面气泡用后续轮次的自然语言覆盖
        workingMessages.push({ role: 'assistant', content: reply });
        workingMessages.push({ role: 'user', content: formatToolResultForModel(pendingTool, toolResult) });
        if (round === AGENT_MAX_TOOL_ROUNDS - 1) {
          reply = '已达到本轮工具调用上限，请根据上面的工具结果继续给我指令或缩小任务范围。';
        }
      }
    } else {
      // 回退：非流式 + 前端模拟打字
      const result = await invoke('ai_chat_messages', { messages: apiMessages, system, profile: preferred });
      reply = (result && result.reply) || '';
      profileId = (result && result.profile_id) || '';
      if (stillCurrent()) await simulateTyping(reply);
    }
  } catch (error) {
    failed = error;
  }

  currentStreamId = null;
  activeTurn = null;

  if (!failed) {
    if (profileId) log(`AI 回复（profile: ${profileId}）`);
    const modelName = profileId ? (profileById(profileId) ? profileById(profileId).name : '') : '';
    const assistantMsg = { role: 'assistant', content: reply || '(无回复)', ts: Date.now(), error: false, model: modelName, profileId };
    if (reasoningAcc) assistantMsg.reasoning = reasoningAcc; // 仅内存保留（不落盘），供本次会话内展示
    if (toolCalls.length) assistantMsg.toolCalls = toolCalls;
    session.messages.push(assistantMsg);
    session.updatedAt = Date.now();
    await storeSaveSession(session);

    if (stillCurrent()) {
      // 用持久化结果重画：得到 Markdown 渲染 + 一致的操作按钮（模型/复制/删除/重新生成）
      renderConversation();
      renderSidebar();
      renderTopbar();
      autoScrollToBottom(true);
    }
    log('消息处理完成');
  } else {
    const errorMsg = `请求失败: ${failed && failed.message ? failed.message : failed}`;
    const fullErr = `${errorMsg}\n\n请检查「设置 → AI 模型」中是否配置了可用的模型。`;

    // 错误消息不进入会话历史（不污染后续上下文），仅在界面展示
    if (stillCurrent()) {
      if (thinking && thinking.parentNode) thinking.parentNode.removeChild(thinking);
      ai.innerHTML = '';
      ai.className = 'msg ai error';
      const msgContent = document.createElement('div');
      msgContent.className = 'msg-content';
      const inner = document.createElement('div');
      inner.className = 'ai-content';
      inner.dataset.raw = fullErr;
      inner.textContent = fullErr;
      msgContent.appendChild(inner);
      ai.appendChild(msgContent);
      const actions = addCopyActionRow(ai, () => inner.dataset.raw);
      actions.appendChild(makeRetryButton());
      autoScrollToBottom();
    }
    await storeSaveSession(session);
    log(errorMsg, true);
  }

  sending = false;
  setComposerSending(false);
  focusComposer();
}

async function send() {
  if (sending) return;

  const ta = document.getElementById('prompt');
  const messages = document.getElementById('messages');
  const promptRaw = ta ? ta.value : '';
  const prompt = promptRaw.trim();
  if (!prompt) return;

  // 确保有当前会话
  let session = currentSession();
  if (!session) {
    newConversation({ focus: false });
    session = currentSession();
  }
  const wasEmpty = session.messages.length === 0;

  // 把含文件路径的版本作为本轮下发内容；历史里只存干净的用户输入
  const filesNote = selectedFiles.length > 0
    ? '\n\n[用户提到的本地文件路径]\n' + selectedFiles.join('\n')
    : '';
  const userContentForModel = prompt + filesNote;

  session.messages.push({ role: 'user', content: prompt, ts: Date.now(), error: false });
  if (!session.title) session.title = deriveTitle(prompt);
  session.updatedAt = Date.now();
  session._persisted = true;

  if (wasEmpty && messages) messages.innerHTML = '';
  renderUserMessage(messages, session.messages[session.messages.length - 1]);
  renderSidebar();
  renderTopbar();

  if (ta) { ta.value = ''; ta.style.height = 'auto'; }

  log(`发送消息: ${prompt}`);
  if (selectedFiles.length > 0) log(`携带文件: ${selectedFiles.join(', ')}`);
  selectedFiles = [];
  updateAttachmentBar();

  await runAssistantTurn(session, userContentForModel);
}

// 重新生成 / 重试：丢弃末尾的助手回答，基于上文再问一次。
async function regenerate() {
  if (sending) return;
  const session = currentSession();
  if (!session) return;

  while (session.messages.length && session.messages[session.messages.length - 1].role === 'assistant') {
    session.messages.pop();
  }
  if (!session.messages.length || session.messages[session.messages.length - 1].role !== 'user') {
    return;
  }
  session.updatedAt = Date.now();
  await storeSaveSession(session);
  renderConversation();
  renderSidebar();
  renderTopbar();
  await runAssistantTurn(session, null);
}

/* ================================================================ */
/*                         侧栏折叠 + 顶栏交互                         */
/* ================================================================ */

const SIDEBAR_KEY = 'aigo_chat_sidebar_collapsed';

function applySidebarCollapsed(collapsed) {
  const sidebar = document.getElementById('convSidebar');
  const expandBtn = document.getElementById('expandBtn');
  if (sidebar) sidebar.classList.toggle('collapsed', collapsed);
  if (expandBtn) expandBtn.style.display = collapsed ? 'inline-flex' : 'none';
  try { localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0'); } catch (e) {}
}

function initChrome() {
  const collapseBtn = document.getElementById('collapseBtn');
  const expandBtn = document.getElementById('expandBtn');
  const newBtn = document.getElementById('newChatBtn');
  const topNewBtn = document.getElementById('topbarNewBtn');
  const menuBtn = document.getElementById('topbarMenuBtn');
  const titleEl = document.getElementById('topbarTitle');
  const search = document.getElementById('convSearch');
  const sysBadge = document.getElementById('systemBadge');

  if (collapseBtn) collapseBtn.onclick = () => applySidebarCollapsed(true);
  if (expandBtn) expandBtn.onclick = () => applySidebarCollapsed(false);
  if (newBtn) newBtn.onclick = () => newConversation();
  if (topNewBtn) topNewBtn.onclick = () => newConversation();
  if (menuBtn) menuBtn.onclick = (e) => { e.stopPropagation(); toggleTopbarMenu(); };
  if (titleEl) titleEl.onclick = () => startTopbarRename();
  if (sysBadge) sysBadge.onclick = () => editSystemPrompt();
  const thinkBtn = document.getElementById('thinkToggle');
  if (thinkBtn) thinkBtn.onclick = () => toggleThinking();
  if (search) search.addEventListener('input', () => renderSidebar());

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'n' || e.key === 'N')) { e.preventDefault(); newConversation(); }
    else if (mod && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      applySidebarCollapsed(false);
      const sb = document.getElementById('convSearch');
      if (sb) sb.focus();
    }
  });

  document.addEventListener('click', (e) => {
    const menu = document.getElementById('topbarMenu');
    const btn = document.getElementById('topbarMenuBtn');
    if (menu && menu.classList.contains('show') && !menu.contains(e.target) && btn && !btn.contains(e.target)) {
      closeTopbarMenu();
    }
  });

  let collapsed = false;
  try { collapsed = localStorage.getItem(SIDEBAR_KEY) === '1'; } catch (e) {}
  applySidebarCollapsed(collapsed);

  // 回到聊天页/窗口重新聚焦时刷新模型列表，跟上设置页的增删
  window.addEventListener('focus', () => loadProfiles());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadProfiles(); });
}

/* ================================================================ */
/*                            初始化                                 */
/* ================================================================ */

window.addEventListener("load", async () => {
  await waitForTauriAPI();

  initAutoScroll();
  initEmojiPicker();
  initModeSelector();
  initChrome();
  setSendEnabled(true);

  conversations = await storeLoadAll();
  conversations.forEach(c => { c._persisted = c.messages.length > 0; });
  conversations.sort((a, b) => b.updatedAt - a.updatedAt);

  const firstActive = conversations.find(c => !c.archived && c.pinned) || conversations.find(c => !c.archived);
  if (firstActive) {
    currentId = firstActive.id;
  } else if (conversations.length) {
    currentId = conversations[0].id;
  } else {
    newConversation({ focus: false });
  }
  renderAll();
  userStickyAtBottom = true;
  autoScrollToBottom(true);

  loadProfiles();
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
      icon: '✨',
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
