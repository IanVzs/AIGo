let currentConnectionId = null;
let currentDbName = null;
let currentTableName = null;
let connectionsData = [];
let loadedDatabasesCache = new Map(); // connectionId -> DatabaseInfo[]
let expandedConnectionIds = new Set(); // connectionIds that should be expanded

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

  if (!window.__TAURI__.event) {
    if (tauri.event && typeof tauri.event.listen === 'function') {
      window.__TAURI__.event = tauri.event;
    }
  }

  return window.__TAURI__;
}

function getTauriApi() {
  const tauri = ensureTauriCompat();
  if (!tauri || !tauri.core || typeof tauri.core.invoke !== 'function') {
    throw new Error('Tauri core.invoke is not available');
  }
  return {
    invoke: tauri.core.invoke.bind(tauri.core)
  };
}

function getTauriEventApi() {
  const tauri = ensureTauriCompat();
  if (!tauri || !tauri.event || typeof tauri.event.listen !== 'function') {
    return null;
  }
  return tauri.event;
}

function getConnectionById(connectionId) {
  return connectionsData.find(c => c.id === connectionId);
}

function isSameTableContext(tab, connectionId, dbName, tableName) {
  return tab
    && String(tab.connectionId) === String(connectionId)
    && tab.dbName === dbName
    && tab.tableName === tableName;
}

// ====== 数据库心跳与自动重连前端逻辑 ======

/** 当前被后端判定为 dead 的连接 id 集合 */
let offlineConnectionIds = new Set();
/** Tauri event listener 的 unlisten 回调 */
let probeUnlistenFns = [];

async function initProbeLoop() {
  try {
    const { invoke } = getTauriApi();
    await invoke('start_probe_loop');
  } catch (e) {
    console.warn('启动数据库探活失败:', e);
  }

  const eventApi = getTauriEventApi();
  if (!eventApi) {
    console.warn('Tauri event API 不可用，数据库心跳事件无法订阅');
    return;
  }

  try {
    const u1 = await eventApi.listen('db-probe-update', e => handleProbeUpdate(e.payload));
    const u2 = await eventApi.listen('db-auto-reconnect', e => handleAutoReconnect(e.payload));
    probeUnlistenFns.push(u1, u2);
  } catch (e) {
    console.warn('订阅数据库心跳事件失败:', e);
  }
}

async function teardownProbeLoop() {
  for (const u of probeUnlistenFns) {
    try { if (typeof u === 'function') u(); } catch (_) { /* ignore */ }
  }
  probeUnlistenFns = [];
  try {
    const { invoke } = getTauriApi();
    await invoke('stop_probe_loop');
  } catch (_) { /* ignore */ }
}

function handleProbeUpdate(payload) {
  if (!payload || !payload.connection_id) return;
  const { connection_id, status, databases, error } = payload;

  if (status === 'healthy') {
    const wasOffline = offlineConnectionIds.delete(connection_id);
    if (wasOffline) {
      showDbToast(`连接「${describeConnection(connection_id)}」已恢复`);
    }
    if (Array.isArray(databases)) {
      loadedDatabasesCache.set(connection_id, databases);
    }
    applyConnectionOfflineUI(connection_id, false);
    refreshExpandedConnectionTree(connection_id);
  } else if (status === 'dead') {
    offlineConnectionIds.add(connection_id);
    applyConnectionOfflineUI(connection_id, true);
    console.warn(`[probe] 连接 ${connection_id} 已断开:`, error);
  }
}

function handleAutoReconnect(payload) {
  if (!payload || !payload.connection_id) return;
  const { connection_id, success, message } = payload;
  const name = describeConnection(connection_id);
  const prefix = success ? '✓ 自动重连成功' : '✗ 自动重连失败';
  showDbToast(`${prefix} · ${name} · ${message || ''}`);
  if (success) {
    offlineConnectionIds.delete(connection_id);
    applyConnectionOfflineUI(connection_id, false);
  }
}

function describeConnection(connectionId) {
  const conn = getConnectionById(connectionId);
  return conn ? conn.name : connectionId;
}

function applyConnectionOfflineUI(connectionId, offline) {
  const selector = `.connection-item[data-connection-id="${CSS.escape(connectionId)}"]`;
  const item = document.querySelector(selector);
  if (!item) return;
  item.classList.toggle('offline', !!offline);
}

function refreshExpandedConnectionTree(connectionId) {
  const selector = `.connection-item[data-connection-id="${CSS.escape(connectionId)}"]`;
  const item = document.querySelector(selector);
  if (!item || !item.classList.contains('expanded')) return;
  const databaseList = item.querySelector('.database-list');
  if (!databaseList) return;
  const dbType = item.dataset.dbType;
  databaseList.innerHTML = '';
  renderCachedDatabases(connectionId, databaseList, dbType);
}

/** 单元格详情 / 行内编辑上下文（提交 UPDATE 时使用） */
let dataDetailContext = null;

function showDbToast(message) {
  let el = document.getElementById('dbToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'dbToast';
    el.className = 'db-toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(function() {
    el.classList.remove('show');
  }, 2200);
}

function quoteIdent(name) {
  return '`' + String(name).replace(/`/g, '``') + '`';
}

/** PG 标识符引用：双引号包裹并对内部双引号转义 */
function quotePgIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

/** 去掉 SQL 开头的注释和空白，返回剩余文本（用于判断首关键字） */
function sqlStripLeadingComments(sql) {
  let s = String(sql || '');
  while (true) {
    s = s.replace(/^\s+/, '').replace(/^[\(;]+/, '');
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      if (nl === -1) return '';
      s = s.slice(nl + 1);
      continue;
    }
    if (s.startsWith('#')) {
      const nl = s.indexOf('\n');
      if (nl === -1) return '';
      s = s.slice(nl + 1);
      continue;
    }
    if (s.startsWith('/*')) {
      const end = s.indexOf('*/');
      if (end === -1) return '';
      s = s.slice(end + 2);
      continue;
    }
    return s;
  }
}

/** 判断 SQL 是否返回结果集（SELECT / SHOW / WITH / EXPLAIN / DESCRIBE / DESC） */
function sqlReturnsRows(sql) {
  const head = sqlStripLeadingComments(sql).split(/\s+/)[0] || '';
  const kw = head.replace(/[^A-Za-z]/g, '').toUpperCase();
  return ['SELECT', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'WITH'].includes(kw);
}

/** 判断 SQL 是否能走「翻页通道」(execute_sql_paged)。
 *  翻页通道会把 SQL 包成 `SELECT * FROM (<sql>) AS _aigo_paged LIMIT N OFFSET M`，
 *  只有 SELECT / WITH（CTE 引出的 SELECT）才是合法的子查询。
 *  SHOW / DESC / DESCRIBE / EXPLAIN 也返回结果集，但被包就会报语法错误
 *  （比如 Lindorm 上 `SHOW CREATE TABLE foo` 包出来直接被解析器拒绝），
 *  这类语句应走 execute_sql_query 直接执行。 */
function sqlIsPageable(sql) {
  const head = sqlStripLeadingComments(sql).split(/\s+/)[0] || '';
  const kw = head.replace(/[^A-Za-z]/g, '').toUpperCase();
  return ['SELECT', 'WITH'].includes(kw);
}

/** 根据连接 db_type 给表名生成默认的 `SELECT *` SQL */
function defaultBrowseSql(dbType, tableName) {
  if (dbType === 'postgres' || dbType === 'postgresql') {
    return `SELECT * FROM ${quotePgIdent(tableName)}`;
  }
  return `SELECT * FROM ${quoteIdent(tableName)}`;
}

function sqlLiteralForValue(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  if (typeof val === 'boolean') return val ? '1' : '0';
  return "'" + String(val).replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
}

/** WHERE 仅使用主键列（与当前行中的旧值） */
function buildPrimaryKeyWhereClause(oldRow, primaryKeyColumns, dbType) {
  const isPg = dbType === 'postgres' || dbType === 'postgresql';
  const q = isPg ? quotePgIdent : quoteIdent;
  const parts = [];
  primaryKeyColumns.forEach(function(k) {
    const v = oldRow[k];
    if (v === null || v === undefined) {
      parts.push(q(k) + ' IS NULL');
    } else {
      parts.push(q(k) + ' = ' + sqlLiteralForValue(v));
    }
  });
  return parts.join(' AND ');
}

function cellValueToEditString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object' && !Array.isArray(val)) return JSON.stringify(val);
  return String(val);
}

function buildUpdateSql(tableName, colName, newValueText, oldRow, primaryKeyColumns, dbType) {
  const isPg = dbType === 'postgres' || dbType === 'postgresql';
  const q = isPg ? quotePgIdent : quoteIdent;
  const oldVal = oldRow[colName];
  let newValParsed;
  const trimmed = newValueText === undefined ? '' : String(newValueText);
  if (oldVal !== null && oldVal !== undefined && typeof oldVal === 'number') {
    const n = Number(trimmed.trim());
    if (!Number.isNaN(n) && trimmed.trim() !== '' && String(n) === trimmed.trim()) {
      newValParsed = n;
    } else {
      newValParsed = trimmed;
    }
  } else if (oldVal === null || oldVal === undefined) {
    if (trimmed.trim() === '') newValParsed = null;
    else newValParsed = trimmed;
  } else {
    newValParsed = trimmed;
  }
  const setPart = q(colName) + ' = ' + sqlLiteralForValue(newValParsed);
  const wherePart = buildPrimaryKeyWhereClause(oldRow, primaryKeyColumns, dbType);
  let sql = 'UPDATE ' + q(tableName) + ' SET ' + setPart + ' WHERE ' + wherePart;
  if (!isPg) sql += ' LIMIT 1';
  return sql;
}

function rowHasAllPrimaryKeys(row, pkCols) {
  if (!row || !pkCols || pkCols.length === 0) return false;
  return pkCols.every(function(pk) {
    return Object.prototype.hasOwnProperty.call(row, pk);
  });
}

function canEditDataCell(ctx) {
  if (!ctx || !ctx.tabId || !ctx.row) return false;
  const tab = tabs.find(function(t) { return t.id === ctx.tabId; });
  if (!tab || tab.type !== 'data' || !tab.tableName) return false;
  const conn = getConnectionById(tab.connectionId);
  // 行内编辑支持 MySQL 与 PostgreSQL：PG 标识符用双引号，MySQL 用反引号。
  // Redis 不是 SQL 模型。其它类型走只读路径，用户可通过 SQL 编辑器手写 UPDATE。
  if (!conn || (conn.db_type !== 'mysql' && conn.db_type !== 'postgres' && conn.db_type !== 'postgresql')) return false;
  const pkCols = tab.primaryKeyColumns;
  if (!pkCols || pkCols.length === 0) return false;
  return rowHasAllPrimaryKeys(ctx.row, pkCols);
}

function attachDataCellOpen(td, headerRow, colName, value, rowIndex) {
  const tabId = headerRow && headerRow.id ? headerRow.id.replace(/_dataHeaderRow$/, '') : '';
  td.dataset.colName = colName;
  td.dataset.fullValue = value;
  td.dataset.rowIndex = String(rowIndex);
  td.classList.add('data-cell-clickable');
  td.addEventListener('click', function() {
    const tr = this.closest('tr');
    let row = null;
    try {
      row = tr && tr.dataset.rowJson ? JSON.parse(tr.dataset.rowJson) : null;
    } catch (e) {
      row = null;
    }
    showDataDetail(colName, value, { tabId: tabId, row: row, rowIndex: rowIndex });
  });
}

function formatRowCount(count) {
  const n = Number(count);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('zh-CN');
}

function setDataStatus(tabId, text, state) {
  const statusEl = document.getElementById(tabId + '_dataStatus');
  if (!statusEl) return;
  statusEl.textContent = text || '';
  statusEl.classList.toggle('is-error', state === 'error');
  statusEl.classList.toggle('is-loading', state === 'loading');
  // 完整文案也写到 title 上，便于鼠标 hover 看长报错。
  statusEl.title = text || '';
}

/** 在数据表 `<tbody>` 里放一行铺满整张表的占位/状态/报错行。
 *  数据 tab 里 thead 列数会随上一次结果变化（可能是 1 列也可能是十几列），
 *  没 colspan 时报错文案只会塞进第一列再被 `text-overflow: ellipsis` 截掉，
 *  用户看到的就只剩"查询失败"。这里按当前 thead 列数算 colspan，把整行让出来。 */
function buildDataTableStatusRow(dataHeaderRow, contentHtml, opts) {
  const colCount = Math.max(1, (dataHeaderRow && dataHeaderRow.children && dataHeaderRow.children.length) || 1);
  const variant = (opts && opts.variant) || 'info';
  const colorVar =
    variant === 'error' ? 'var(--text-danger)' :
    variant === 'muted' ? 'var(--text-muted)' :
    'var(--text-primary)';
  // pre-wrap + break-word 让长错误消息能换行；padding 让多行报错不挤在一起。
  return (
    '<tr><td colspan="' + colCount + '" ' +
    'style="text-align:center;color:' + colorVar + ';white-space:pre-wrap;' +
    'word-break:break-word;padding:16px 24px;line-height:1.5;">' +
    contentHtml +
    '</td></tr>'
  );
}

function setResultStatus(tabId, response, source) {
  const activeTab = tabs.find(function(t) { return t.id === tabId; });
  const data = Array.isArray(response && response.data) ? response.data : [];
  const loaded = data.length;
  const total = Number(response && response.total);
  const totalExact = !!(response && (response.total_exact === true || response.totalExact === true));
  const truncated = !!(response && response.truncated === true);

  if (source === 'browse') {
    const page = activeTab && activeTab.page ? activeTab.page : 1;
    const pageSize = activeTab && activeTab.pageSize ? activeTab.pageSize : 100;
    const start = loaded > 0 ? (page - 1) * pageSize + 1 : 0;
    const end = loaded > 0 ? start + loaded - 1 : 0;
    if (totalExact && Number.isFinite(total)) {
      setDataStatus(tabId, total > 0
        ? `第 ${formatRowCount(page)} 页，显示 ${formatRowCount(start)}-${formatRowCount(end)} / 共 ${formatRowCount(total)} 行`
        : '共 0 行');
    } else {
      setDataStatus(tabId, `第 ${formatRowCount(page)} 页，已加载 ${formatRowCount(loaded)} 行`);
    }
    return;
  }

  if (truncated) {
    // 5000 行硬上限触发：明确提醒用户加 LIMIT，避免他们误以为表里就这么多数据
    setDataStatus(
      tabId,
      `⚠️ 已截断：仅展示前 ${formatRowCount(loaded)} 行（后端为防 OOM 设 5000 行上限）。请在 SQL 末尾加 LIMIT 限定范围。`
    );
    return;
  }
  setDataStatus(tabId, `查询返回 ${formatRowCount(loaded)} 行`);
}

function updateDataPager(tabId, response, source) {
  const pager = document.getElementById(tabId + '_dataPager');
  const pageInfo = document.getElementById(tabId + '_pageInfo');
  const pageSizeSelect = document.getElementById(tabId + '_pageSizeSelect');
  const activeTab = tabs.find(function(t) { return t.id === tabId; });
  if (!pager || !activeTab) return;

  if (source !== 'browse') {
    pager.hidden = true;
    return;
  }

  const data = Array.isArray(response && response.data) ? response.data : [];
  const loaded = data.length;
  const page = activeTab.page || 1;
  const pageSize = activeTab.pageSize || 100;
  const total = Number(response && response.total);
  const totalExact = !!(response && (response.total_exact === true || response.totalExact === true));
  const totalPages = totalExact && Number.isFinite(total)
    ? Math.max(1, Math.ceil(total / pageSize))
    : null;

  activeTab.total = Number.isFinite(total) ? total : loaded;
  activeTab.totalExact = totalExact;
  activeTab.totalPages = totalPages;
  activeTab.canNextPage = totalExact ? page < totalPages : loaded === pageSize;

  pager.hidden = false;
  if (pageInfo) {
    pageInfo.textContent = totalPages
      ? `第 ${formatRowCount(page)} / ${formatRowCount(totalPages)} 页`
      : `第 ${formatRowCount(page)} 页`;
  }
  if (pageSizeSelect) {
    pageSizeSelect.value = String(pageSize);
  }

  pager.querySelectorAll('[data-page-action]').forEach(function(btn) {
    const action = btn.getAttribute('data-page-action');
    const disabled =
      (action === 'first' || action === 'prev') ? page <= 1 :
      (action === 'next') ? !activeTab.canNextPage :
      (action === 'last') ? (!totalPages || page >= totalPages) :
      false;
    btn.disabled = disabled;
  });
}

// 后台统计到的精确总行数回来后，只刷新底部状态栏与翻页信息，不重渲染表格数据。
function applyAsyncCount(tabId, total) {
  const tab = tabs.find(function(t) { return t.id === tabId; });
  if (!tab) return;
  const data = Array.isArray(tab.currentPageData) ? tab.currentPageData : [];
  const response = { data: data, total: total, total_exact: true };
  setResultStatus(tabId, response, 'browse');
  updateDataPager(tabId, response, 'browse');
}

// 打开表 / 翻页 / 执行可翻页 SQL 后，另开一个后台请求去统计精确总行数——与主流程
// 互不阻塞（不 await）。10 分钟拿不到就放弃，UI 一直保持"未知总数"也没关系。
// 结果回来时只有该 tab 仍在看同一条 SQL（baseSql 未变）才刷新，否则丢弃，防止串页。
function startAsyncCount(tabId, connectionId, dbName, sql) {
  const tab = tabs.find(function(t) { return t.id === tabId; });
  if (!tab || !sql) return;
  // 同一条 SQL 已统计出精确总数：直接复用缓存，避免翻页时重复跑昂贵的 COUNT。
  if (tab.countedSql === sql && Number.isFinite(tab.countedTotal)) {
    applyAsyncCount(tabId, tab.countedTotal);
    return;
  }
  // 同一条 SQL 已有后台统计在跑：不重复发起（翻页时尤为重要，别开一堆 COUNT）。
  if (tab.countingSql === sql) return;
  tab.countingSql = sql;

  const { invoke } = getTauriApi();

  // 前端侧的 10 分钟总时限：到点仍未返回就当放弃（后端连接也会自行超时释放）。
  let settled = false;
  const finish = function() {
    settled = true;
    const cur = tabs.find(function(t) { return t.id === tabId; });
    if (cur && cur.countingSql === sql) cur.countingSql = null;
  };
  const timer = setTimeout(function() {
    if (settled) return;
    console.debug('后台统计总数超过 10 分钟，放弃:', sql);
    finish();
  }, 10 * 60 * 1000);

  invoke('count_sql_rows', {
    connectionId: connectionId,
    dbName: dbName,
    sql: sql,
  }).then(function(total) {
    clearTimeout(timer);
    if (settled) return;
    finish();
    const cur = tabs.find(function(t) { return t.id === tabId; });
    // baseSql 变了说明用户已翻到别的查询，这次结果作废。
    if (!cur || cur.baseSql !== sql) return;
    if (typeof total === 'number' && total >= 0) {
      cur.countedSql = sql;
      cur.countedTotal = total;
      applyAsyncCount(tabId, total);
    }
  }).catch(function(err) {
    clearTimeout(timer);
    if (settled) return;
    finish();
    console.debug('后台统计总数失败:', err);
  });
}

function initDataPager(tabId) {
  const pager = document.getElementById(tabId + '_dataPager');
  if (!pager || pager._dataPagerInited) return;
  pager._dataPagerInited = true;

  pager.addEventListener('click', function(e) {
    const rawTarget = e.target;
    const target = rawTarget && rawTarget.closest
      ? rawTarget
      : (rawTarget && rawTarget.parentElement ? rawTarget.parentElement : null);
    const btn = target && target.closest('[data-page-action]');
    if (!btn || btn.disabled) return;
    const activeTab = tabs.find(function(t) { return t.id === tabId; });
    if (!activeTab) return;

    const action = btn.getAttribute('data-page-action');
    if (action === 'first') {
      activeTab.page = 1;
    } else if (action === 'prev') {
      activeTab.page = Math.max(1, (activeTab.page || 1) - 1);
    } else if (action === 'next') {
      activeTab.page = (activeTab.page || 1) + 1;
    } else if (action === 'last' && activeTab.totalPages) {
      activeTab.page = activeTab.totalPages;
    }

    loadTableData(activeTab.connectionId, activeTab.dbName, activeTab.tableName, tabId);
  });

  const pageSizeSelect = document.getElementById(tabId + '_pageSizeSelect');
  if (pageSizeSelect) {
    pageSizeSelect.addEventListener('change', function() {
      const activeTab = tabs.find(function(t) { return t.id === tabId; });
      if (!activeTab) return;
      activeTab.pageSize = Number(this.value) || 100;
      activeTab.page = 1;
      loadTableData(activeTab.connectionId, activeTab.dbName, activeTab.tableName, tabId);
    });
  }
}

async function reloadTabGrid(tabId) {
  const t = tabs.find(function(x) { return x.id === tabId; });
  if (!t) return;
  const dataHeaderRow = document.getElementById(tabId + '_dataHeaderRow');
  const dataBody = document.getElementById(tabId + '_dataBody');
  if (!dataHeaderRow || !dataBody) return;
  if (t.type === 'data' && t.lastDataSource === 'browse') {
    await loadTableData(t.connectionId, t.dbName, t.tableName, tabId);
  } else if (t.lastExecutedSql && t.connectionId && t.dbName) {
    const conn = getConnectionById(t.connectionId);
    const qt = conn && conn.db_type === 'redis' ? 'redis' : 'mysql';
    const { invoke } = getTauriApi();
    const result = await invoke('execute_sql_query', {
      connectionId: t.connectionId,
      dbName: t.dbName,
      sql: t.lastExecutedSql
    });
    setResultStatus(tabId, result, 'query');
    updateDataPager(tabId, result, 'query');
    await renderTableData(result.data, dataHeaderRow, dataBody, qt, 'query');
  }
}

ThemeManager.initIframePage();

window.addEventListener('load', function() {
  ensureTauriCompat();
  initResizer();
  initTabs();
  initConnectionModal();
  initDisconnectModal();
  initSideTabs();
  initDbSearch();
  initSnippets();
  loadConnections();
  initProbeLoop();
});

window.addEventListener('beforeunload', function() {
  teardownProbeLoop();
});

function initSqlQuery() {
  const executeBtn = document.getElementById('executeSqlBtn');
  const historyBtn = document.getElementById('historySqlBtn');
  const sqlInput = document.getElementById('sqlQueryInput');
  
  let sqlHistory = JSON.parse(localStorage.getItem('sqlHistory') || '[]');
  
  const editor = CodeMirror.fromTextArea(sqlInput, {
    mode: 'text/x-sql',
    theme: 'material',
    lineNumbers: false,
    lineWrapping: true,
    indentUnit: 2,
    autoCloseBrackets: true,
    matchBrackets: true,
    showHint: true,
    hintOptions: {
      completeSingle: false,
      closeOnUnfocus: true,
      container: document.body,
      tables: {},
      defaultTable: '',
      disableKeywords: false
    },
    extraKeys: {
      'Ctrl-Space': 'autocomplete',
      'Tab': function(cm) {
        if (cm.somethingSelected()) {
          cm.indentSelection('add');
        } else {
          cm.replaceSelection('  ', 'end');
        }
      },
      'Ctrl-Enter': function(cm) {
        executeBtn.click();
      }
    },
    gutters: [],
    viewportMargin: Infinity
  });
  
  editor.setOption('hintOptions', {
    hint: function(cm) {
      const cur = cm.getCursor();
      const token = cm.getTokenAt(cur);
      const start = token.start;
      const end = cur.ch;
      const line = cm.getLine(cur.line);
      const word = token.string;
      
      const sqlKeywords = [
        'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'LIKE', 'BETWEEN',
        'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE',
        'DROP', 'ALTER', 'ADD', 'COLUMN', 'INDEX', 'PRIMARY', 'KEY', 'FOREIGN',
        'REFERENCES', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'OUTER', 'ON', 'AS',
        'ORDER', 'BY', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'DISTINCT', 'COUNT',
        'SUM', 'AVG', 'MAX', 'MIN', 'UNION', 'ALL', 'EXISTS', 'CASE', 'WHEN',
        'THEN', 'ELSE', 'END', 'NULL', 'IS', 'ASC', 'DESC', 'USE', 'DATABASE',
        'SHOW', 'TABLES', 'DESCRIBE', 'DESC', 'TRUNCATE', 'RENAME', 'GRANT',
        'REVOKE', 'COMMIT', 'ROLLBACK', 'TRANSACTION', 'BEGIN', 'START'
      ];
      
      const sqlFunctions = [
        'COUNT', 'SUM', 'AVG', 'MAX', 'MIN', 'CONCAT', 'SUBSTRING', 'LENGTH',
        'UPPER', 'LOWER', 'TRIM', 'LTRIM', 'RTRIM', 'REPLACE', 'REVERSE',
        'DATE', 'NOW', 'CURDATE', 'CURTIME', 'YEAR', 'MONTH', 'DAY', 'HOUR',
        'MINUTE', 'SECOND', 'DATEDIFF', 'DATE_ADD', 'DATE_SUB', 'COALESCE',
        'IFNULL', 'NULLIF', 'CAST', 'CONVERT', 'ABS', 'CEIL', 'FLOOR', 'ROUND',
        'RAND', 'POW', 'SQRT', 'MOD', 'IF', 'CASE', 'GROUP_CONCAT'
      ];
      
      let tableNames = [];
      if (window.currentDbName) {
        tableNames = ['users', 'orders', 'products', 'categories'];
      }
      
      let suggestions = [];
      
      if (word.length > 0) {
        sqlKeywords.forEach(keyword => {
          if (keyword.toLowerCase().startsWith(word.toLowerCase())) {
            suggestions.push({
              text: keyword,
              displayText: keyword,
              className: 'cm-keyword'
            });
          }
        });
        
        sqlFunctions.forEach(func => {
          if (func.toLowerCase().startsWith(word.toLowerCase())) {
            suggestions.push({
              text: func + '()',
              displayText: func + '()',
              className: 'cm-function'
            });
          }
        });
        
        tableNames.forEach(table => {
          if (table.toLowerCase().startsWith(word.toLowerCase())) {
            suggestions.push({
              text: table,
              displayText: table,
              className: 'cm-variable'
            });
          }
        });
      } else {
        suggestions = sqlKeywords.slice(0, 10).map(keyword => ({
          text: keyword,
          displayText: keyword,
          className: 'cm-keyword'
        }));
      }
      
      if (suggestions.length > 0) {
        return {
          list: suggestions,
          from: CodeMirror.Pos(cur.line, start),
          to: CodeMirror.Pos(cur.line, end)
        };
      }
    }
  });
  
  function updateTheme() {
    const theme = document.body.getAttribute('data-theme') || 'light';
    editor.setOption('theme', theme === 'dark' ? 'dracula' : 'material');
  }
  updateTheme();
  document.addEventListener('aigo-themechange', updateTheme);
  
  function getEditorValue() {
    return editor.getValue();
  }
  
  function setEditorValue(value) {
    editor.setValue(value);
  }
  
  executeBtn.addEventListener('click', async function() {
    const sql = getEditorValue().trim();
    if (!sql) {
      alert('请输入 SQL 查询语句');
      return;
    }
    
    if (!currentConnectionId || !currentDbName) {
      alert('请先选择一个表');
      return;
    }
    
    try {
      const { invoke } = getTauriApi();
      const result = await invoke('execute_sql_query', {
        connectionId: currentConnectionId,
        dbName: currentDbName,
        sql: sql
      });
      
      const dataHeaderRow = document.getElementById('dataHeaderRow');
      const dataBody = document.getElementById('dataBody');
      await renderTableData(result.data, dataHeaderRow, dataBody, 'mysql', null);
      
      if (!sqlHistory.includes(sql)) {
        sqlHistory.unshift(sql);
        if (sqlHistory.length > 20) {
          sqlHistory = sqlHistory.slice(0, 20);
        }
        localStorage.setItem('sqlHistory', JSON.stringify(sqlHistory));
      }
      
      console.log('SQL 查询成功，返回', result.data.length, '行数据');
    } catch (error) {
      console.error('SQL 查询失败:', error);
      alert('SQL 查询失败: ' + error);
    }
  });
  
  historyBtn.addEventListener('click', function() {
    if (sqlHistory.length === 0) {
      alert('暂无历史记录');
      return;
    }
    
    const modal = document.createElement('div');
    modal.className = 'sql-history-modal';
    modal.innerHTML = `
      <div class="sql-history-content">
        <div class="sql-history-header">
          <h3>SQL 历史记录</h3>
          <button class="btn-icon close-history">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
        <div class="sql-history-list">
          ${sqlHistory.map((sql, index) => `
            <div class="sql-history-item" data-index="${index}">
              <div class="sql-history-text">${escapeHtml(sql)}</div>
              <button class="btn-icon delete-history" data-index="${index}">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            </div>
          `).join('')}
        </div>
      </div>
    `;
    
    document.body.appendChild(modal);
    
    modal.querySelector('.close-history').addEventListener('click', function() {
      document.body.removeChild(modal);
    });
    
    modal.addEventListener('click', function(e) {
      if (e.target === modal) {
        document.body.removeChild(modal);
      }
    });
    
    modal.querySelectorAll('.sql-history-item').forEach(item => {
      item.addEventListener('click', function(e) {
        if (!e.target.closest('.delete-history')) {
          const index = parseInt(this.getAttribute('data-index'));
          setEditorValue(sqlHistory[index]);
          document.body.removeChild(modal);
          editor.focus();
        }
      });
    });
    
    modal.querySelectorAll('.delete-history').forEach(btn => {
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        const index = parseInt(this.getAttribute('data-index'));
        sqlHistory.splice(index, 1);
        localStorage.setItem('sqlHistory', JSON.stringify(sqlHistory));
        document.body.removeChild(modal);
        historyBtn.click();
      });
    });
  });
  
  editor.on('keydown', function(instance, event) {
    if (event.ctrlKey && event.key === 'Enter') {
      event.preventDefault();
      executeBtn.click();
    }
  });
  
  window.sqlEditor = editor;
}

function initResizer() {
  const resizer = document.getElementById('resizer');
  const connectionPanel = document.getElementById('connectionPanel');
  const dbContent = document.querySelector('.db-content');
  
  let isResizing = false;
  let startX = 0;
  let startWidth = 0;
  
  resizer.addEventListener('mousedown', function(e) {
    isResizing = true;
    startX = e.clientX;
    startWidth = connectionPanel.offsetWidth;
    resizer.classList.add('dragging');
    
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  });
  
  document.addEventListener('mousemove', function(e) {
    if (!isResizing) return;
    
    const dx = e.clientX - startX;
    const newWidth = startWidth + dx;
    
    const minWidth = 200;
    const maxWidth = 500;
    
    if (newWidth >= minWidth && newWidth <= maxWidth) {
      connectionPanel.style.width = newWidth + 'px';
      updateTabNavScroll();
    }
  });
  
  document.addEventListener('mouseup', function() {
    if (isResizing) {
      isResizing = false;
      resizer.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
  });
}

let tabs = [];
let activeTabId = null;

function initTabs() {
  const tabNav = document.getElementById('tabNav');

  // 拖拽刚结束时抑制随之而来的 click，避免误触发激活/关闭
  let suppressNextClick = false;

  tabNav.addEventListener('click', function(e) {
    if (suppressNextClick) { suppressNextClick = false; return; }
    const tabItem = e.target.closest('.tab-item');
    if (tabItem && !e.target.closest('.close-tab')) {
      const tabId = tabItem.getAttribute('data-tab-id');
      activateTab(tabId);
    }
  });
  
  tabNav.addEventListener('click', function(e) {
    const closeBtn = e.target.closest('.close-tab');
    if (closeBtn) {
      const tabId = closeBtn.closest('.tab-item').getAttribute('data-tab-id');
      closeTab(tabId);
    }
  });

  // 鼠标中键点击标签页关闭（与浏览器标签一致）
  tabNav.addEventListener('mousedown', function(e) {
    // 阻止中键默认的自动滚动模式
    if (e.button === 1 && e.target.closest('.tab-item')) {
      e.preventDefault();
    }
  });
  tabNav.addEventListener('auxclick', function(e) {
    if (e.button !== 1) return;
    const tabItem = e.target.closest('.tab-item');
    if (tabItem) {
      const tabId = tabItem.getAttribute('data-tab-id');
      closeTab(tabId);
    }
  });

  // 拖拽排序：用指针事件自己实现，避免原生 DnD 的拖影与「拖着拖着选中文字」问题
  let drag = null;
  const DRAG_THRESHOLD = 5;

  tabNav.addEventListener('pointerdown', function(e) {
    if (e.button !== 0) return; // 仅左键
    const tabItem = e.target.closest('.tab-item');
    if (!tabItem || e.target.closest('.close-tab')) return;
    drag = {
      el: tabItem,
      tabId: tabItem.getAttribute('data-tab-id'),
      startX: e.clientX,
      pointerId: e.pointerId,
      active: false,
    };
  });

  tabNav.addEventListener('pointermove', function(e) {
    if (!drag) return;
    if (!drag.active) {
      // 超过阈值才真正进入拖拽，保证普通点击不受影响
      if (Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD) return;
      drag.active = true;
      drag.el.classList.add('dragging');
      activateTab(drag.tabId); // 抓起即激活，符合浏览器习惯
      document.body.classList.add('tab-dragging');
      try { tabNav.setPointerCapture(drag.pointerId); } catch (_) { /* ignore */ }
    }
    // 按指针位置在其它标签之间实时插入
    const others = Array.from(tabNav.querySelectorAll('.tab-item:not(.dragging)'));
    let inserted = false;
    for (const sib of others) {
      const rect = sib.getBoundingClientRect();
      if (e.clientX < rect.left + rect.width / 2) {
        tabNav.insertBefore(drag.el, sib);
        inserted = true;
        break;
      }
    }
    if (!inserted) tabNav.appendChild(drag.el);
  });

  const endTabDrag = function() {
    if (!drag) return;
    if (drag.active) {
      drag.el.classList.remove('dragging');
      document.body.classList.remove('tab-dragging');
      try { tabNav.releasePointerCapture(drag.pointerId); } catch (_) { /* ignore */ }
      syncTabsOrderFromDom();
      // 抑制本次拖拽收尾时浏览器补发的 click
      suppressNextClick = true;
      setTimeout(function() { suppressNextClick = false; }, 0);
    }
    drag = null;
  };
  tabNav.addEventListener('pointerup', endTabDrag);
  tabNav.addEventListener('pointercancel', endTabDrag);

  // 窗口/面板尺寸变化时重新判断是否需要横向滚动条
  window.addEventListener('resize', updateTabNavScroll);
}

/** 把 tabs 数组顺序同步成标签栏 DOM 的可见顺序（拖拽排序后调用） */
function syncTabsOrderFromDom() {
  const tabNav = document.getElementById('tabNav');
  if (!tabNav) return;
  const order = Array.from(tabNav.querySelectorAll('.tab-item'))
    .map(el => el.getAttribute('data-tab-id'));
  tabs.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

/**
 * 标签溢出检测：仅在标签横向溢出时给 .tab-nav 加 has-x-scroll，
 * 让滚动条以独立的下方区域出现、不挤占标签高度（避免遮挡文字）。
 * 标签增删 / 窗口缩放后都应调用。
 */
function updateTabNavScroll() {
  const tabNav = document.getElementById('tabNav');
  if (!tabNav) return;
  const overflowing = tabNav.scrollWidth > tabNav.clientWidth + 1;
  tabNav.classList.toggle('has-x-scroll', overflowing);
}

// ====== 侧栏横向切换：连接 / 搜索 / SQL 文件 ======

const SIDE_VIEW_MAP = { connections: 'connectionsView', search: 'searchView', snippets: 'snippetsView' };

function initSideTabs() {
  const tabs = document.getElementById('sideTabs');
  if (!tabs) return;
  tabs.addEventListener('click', function(e) {
    const btn = e.target.closest('.side-tab');
    if (btn) switchSideView(btn.dataset.view);
  });
}

function switchSideView(view) {
  if (!SIDE_VIEW_MAP[view]) return;
  document.querySelectorAll('.side-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.view === view);
  });
  document.querySelectorAll('.side-view').forEach(v => v.classList.remove('active'));
  const target = document.getElementById(SIDE_VIEW_MAP[view]);
  if (target) target.classList.add('active');
  if (view === 'search') {
    const input = document.getElementById('dbSearchInput');
    if (input) setTimeout(() => input.focus(), 0);
  } else if (view === 'snippets' && !snippetsLoaded) {
    loadSnippets();
  }
}

// ====== 搜索视图：全局搜索连接 / 数据库 / 表 ======

/** 当前渲染的搜索结果（点击时按 data-idx 取回原始对象，避免 id 类型被字符串化） */
let dbSearchResultsCache = [];

function initDbSearch() {
  const input = document.getElementById('dbSearchInput');
  const results = document.getElementById('dbSearchResults');
  const summary = document.getElementById('dbSearchSummary');
  if (!input || !results || !summary) return;

  let timer = null;
  input.addEventListener('input', function() {
    clearTimeout(timer);
    timer = setTimeout(() => renderDbSearch(input.value.trim()), 120);
  });
  input.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      input.value = '';
      renderDbSearch('');
    }
  });

  results.addEventListener('click', function(e) {
    const el = e.target.closest('.search-result');
    if (!el) return;
    const m = dbSearchResultsCache[Number(el.dataset.idx)];
    if (!m) return;
    if (m.kind === 'table') {
      createDataTab(m.connId, m.dbName, m.tableName);
    } else if (m.kind === 'database') {
      revealInTree(m.connId, m.dbName);
    } else {
      revealInTree(m.connId, null);
    }
  });

  summary.addEventListener('click', async function(e) {
    if (!e.target.closest('[data-action="index-all"]')) return;
    await indexAllConnections(summary);
    renderDbSearch(input.value.trim());
  });

  // 初始提示
  renderDbSearch('');
}

function renderDbSearch(query) {
  const results = document.getElementById('dbSearchResults');
  const summary = document.getElementById('dbSearchSummary');
  if (!results || !summary) return;

  dbSearchResultsCache = [];
  results.innerHTML = '';

  const q = query.toLowerCase();
  const unindexed = connectionsData.filter(c => !loadedDatabasesCache.has(c.id));

  if (!q) {
    summary.innerHTML = unindexed.length
      ? '输入关键字搜索连接 / 数据库 / 表。<a data-action="index-all">索引全部</a>以扩大搜索范围。'
      : '输入关键字搜索连接 / 数据库 / 表。';
    return;
  }

  const MAX = 300;
  const matches = [];
  connectionsData.forEach(conn => {
    const connName = conn.name || '';
    if (connName.toLowerCase().includes(q)) {
      matches.push({ kind: 'connection', connId: conn.id, label: connName, sub: (conn.db_type || '').toUpperCase() });
    }
    const dbs = loadedDatabasesCache.get(conn.id) || [];
    dbs.forEach(db => {
      const dbName = db.name || '';
      if (dbName.toLowerCase().includes(q)) {
        matches.push({ kind: 'database', connId: conn.id, dbName: dbName, label: dbName, sub: connName });
      }
      (db.tables || []).forEach(t => {
        const tn = String(t);
        if (tn.toLowerCase().includes(q)) {
          matches.push({ kind: 'table', connId: conn.id, dbName: dbName, tableName: tn, label: tn, sub: connName + ' / ' + dbName });
        }
      });
    });
  });

  const order = { table: 0, database: 1, connection: 2 };
  matches.sort((a, b) => (order[a.kind] - order[b.kind]) || a.label.localeCompare(b.label));

  const shown = matches.slice(0, MAX);
  dbSearchResultsCache = shown;

  if (shown.length === 0) {
    summary.innerHTML = '';
    results.innerHTML = '<div class="search-empty">未找到匹配项'
      + (unindexed.length ? '<br>部分连接尚未索引，点上方“索引全部”再试' : '')
      + '</div>';
    return;
  }

  summary.innerHTML = matches.length + ' 个结果'
    + (matches.length > MAX ? '（仅显示前 ' + MAX + '）' : '')
    + (unindexed.length ? ' · <a data-action="index-all">索引全部</a>' : '');

  const frag = document.createDocumentFragment();
  shown.forEach((m, idx) => {
    const el = document.createElement('div');
    el.className = 'search-result';
    el.dataset.idx = String(idx);
    el.title = m.sub ? (m.label + '\n' + m.sub) : m.label;
    el.innerHTML = searchKindIcon(m.kind)
      + '<div class="sr-main">'
      + '<span class="sr-label">' + highlightMatch(m.label, query) + '</span>'
      + (m.sub ? '<span class="sr-sub">' + escapeHtml(m.sub) + '</span>' : '')
      + '</div>';
    frag.appendChild(el);
  });
  results.appendChild(frag);
}

function highlightMatch(text, query) {
  const s = String(text);
  if (!query) return escapeHtml(s);
  const i = s.toLowerCase().indexOf(query.toLowerCase());
  if (i < 0) return escapeHtml(s);
  return escapeHtml(s.slice(0, i))
    + '<mark>' + escapeHtml(s.slice(i, i + query.length)) + '</mark>'
    + escapeHtml(s.slice(i + query.length));
}

function searchKindIcon(kind) {
  if (kind === 'table') {
    return '<svg class="sr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line></svg>';
  }
  if (kind === 'database') {
    return '<svg class="sr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path></svg>';
  }
  return '<svg class="sr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="8" rx="2"></rect><rect x="2" y="14" width="20" height="8" rx="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>';
}

/** 切到连接管理视图并在树里展开/定位到目标连接（及数据库） */
async function revealInTree(connId, dbName) {
  switchSideView('connections');
  const item = document.querySelector('.connection-item[data-connection-id="' + CSS.escape(String(connId)) + '"]');
  if (!item) return;
  const header = item.querySelector('.connection-header');
  if (header && !item.classList.contains('expanded')) {
    header.click();
  }
  item.scrollIntoView({ block: 'nearest' });
  if (!dbName) return;
  // 数据库节点是展开连接后异步渲染的，轮询等待其出现再展开
  for (let i = 0; i < 30; i++) {
    const dbItem = item.querySelector('.database-item[data-db-name="' + CSS.escape(dbName) + '"]');
    if (dbItem) {
      const dbHeader = dbItem.querySelector('.database-header');
      // Redis 的库点击会开控制台，这里只做定位不主动展开
      if (dbHeader && dbItem.dataset.dbType !== 'redis' && !dbItem.classList.contains('expanded')) {
        dbHeader.click();
      }
      dbItem.scrollIntoView({ block: 'nearest' });
      return;
    }
    await new Promise(r => setTimeout(r, 60));
  }
}

/** 为尚未索引的连接拉取数据库/表列表，扩大搜索覆盖范围（用户主动触发） */
async function indexAllConnections(summaryEl) {
  const targets = connectionsData.filter(c => !loadedDatabasesCache.has(c.id));
  if (targets.length === 0) return;
  if (summaryEl) {
    summaryEl.innerHTML = '<span class="db-spinner db-spinner--sm"></span> 正在索引 ' + targets.length + ' 个连接…';
  }
  let okCount = 0;
  for (const c of targets) {
    try {
      const { invoke } = getTauriApi();
      const dbs = await invoke('get_databases', { connectionId: c.id });
      loadedDatabasesCache.set(c.id, dbs || []);
      okCount++;
    } catch (e) {
      console.warn('索引连接失败:', c.name, e);
    }
  }
  if (okCount > 0) showDbToast('已索引 ' + okCount + ' 个连接');
}

// ====== SQL 文件管理：常用 SQL / Redis 片段的分类存储 ======

/** 分类树：[{ id, name, collapsed, snippets: [{ id, name, type, content, updatedAt }] }] */
let snippetCategories = [];
let snippetsLoaded = false;
/** 当前正在编辑的片段定位（null 表示新建）；newCategoryId 用于新建时预选分类 */
let snippetEditing = null;

function genSnippetId(prefix) {
  return prefix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

async function loadSnippets() {
  try {
    const { invoke } = getTauriApi();
    const data = await invoke('sql_snippets_load');
    snippetCategories = Array.isArray(data) ? data : [];
  } catch (e) {
    console.error('加载 SQL 片段失败:', e);
    snippetCategories = [];
  }
  snippetsLoaded = true;
  renderSnippetTree();
}

async function saveSnippets() {
  try {
    const { invoke } = getTauriApi();
    await invoke('sql_snippets_save', { categories: snippetCategories });
  } catch (e) {
    console.error('保存 SQL 片段失败:', e);
    showDbToast('保存失败：' + String(e));
  }
}

function findSnippetCategory(catId) {
  return snippetCategories.find(c => c.id === catId);
}

function initSnippets() {
  const tree = document.getElementById('snippetTree');
  const newCatBtn = document.getElementById('newSnippetCategoryBtn');
  const newSnippetBtn = document.getElementById('newSnippetBtn');
  if (!tree) return;

  if (newCatBtn) {
    newCatBtn.addEventListener('click', function() {
      const name = (prompt('新建分类名称：', '') || '').trim();
      if (!name) return;
      snippetCategories.push({ id: genSnippetId('cat'), name: name, collapsed: false, snippets: [] });
      saveSnippets();
      renderSnippetTree();
    });
  }

  if (newSnippetBtn) {
    newSnippetBtn.addEventListener('click', function() {
      openSnippetModal(null, null);
    });
  }

  // 分类折叠 / 片段打开（事件委托）
  tree.addEventListener('click', function(e) {
    const catHeader = e.target.closest('.snippet-cat-header');
    if (catHeader) {
      const cat = findSnippetCategory(catHeader.dataset.catId);
      if (cat) {
        cat.collapsed = !cat.collapsed;
        saveSnippets();
        renderSnippetTree();
      }
      return;
    }
    const item = e.target.closest('.snippet-item');
    if (item) {
      openSnippetModal(item.dataset.catId, item.dataset.snippetId);
    }
  });

  // 右键菜单
  tree.addEventListener('contextmenu', function(e) {
    const item = e.target.closest('.snippet-item');
    if (item) {
      e.preventDefault();
      showSnippetItemMenu(e, item.dataset.catId, item.dataset.snippetId);
      return;
    }
    const catHeader = e.target.closest('.snippet-cat-header');
    if (catHeader) {
      e.preventDefault();
      showSnippetCategoryMenu(e, catHeader.dataset.catId);
    }
  });

  initSnippetModal();
}

function renderSnippetTree() {
  const tree = document.getElementById('snippetTree');
  if (!tree) return;
  tree.innerHTML = '';

  if (snippetCategories.length === 0) {
    tree.innerHTML = '<div class="snippet-empty">还没有 SQL 文件<br>点上方按钮新建分类或文件</div>';
    return;
  }

  const frag = document.createDocumentFragment();
  snippetCategories.forEach(cat => {
    const catEl = document.createElement('div');
    catEl.className = 'snippet-category' + (cat.collapsed ? ' collapsed' : '');

    const header = document.createElement('div');
    header.className = 'snippet-cat-header';
    header.dataset.catId = cat.id;
    header.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="6 9 12 15 18 9"></polygon></svg>'
      + '<span class="snippet-cat-name">' + escapeHtml(cat.name) + '</span>'
      + '<span class="snippet-cat-count">' + (cat.snippets ? cat.snippets.length : 0) + '</span>';

    const list = document.createElement('div');
    list.className = 'snippet-list';
    const snippets = cat.snippets || [];
    if (snippets.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'snippet-cat-empty';
      empty.textContent = '空分类';
      list.appendChild(empty);
    } else {
      snippets.forEach(s => {
        const it = document.createElement('div');
        it.className = 'snippet-item';
        it.dataset.catId = cat.id;
        it.dataset.snippetId = s.id;
        it.title = s.name;
        const typeClass = s.type === 'redis' ? 'type-redis' : (s.type === 'other' ? '' : 'type-sql');
        const typeLabel = s.type === 'redis' ? 'REDIS' : (s.type === 'other' ? '通用' : 'SQL');
        it.innerHTML = '<svg class="si-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>'
          + '<span class="snippet-name">' + escapeHtml(s.name) + '</span>'
          + '<span class="snippet-type-badge ' + typeClass + '">' + typeLabel + '</span>';
        list.appendChild(it);
      });
    }

    catEl.appendChild(header);
    catEl.appendChild(list);
    frag.appendChild(catEl);
  });
  tree.appendChild(frag);
}

// ---- SQL 文件编辑模态框 ----

function initSnippetModal() {
  const modal = document.getElementById('snippetModal');
  if (!modal) return;
  const closeOnBg = function(e) { if (e.target === modal) modal.classList.remove('active'); };
  modal.addEventListener('click', closeOnBg);

  const catSelect = document.getElementById('snippetCategorySelect');
  catSelect.addEventListener('change', function() {
    if (this.value === '__new__') {
      const name = (prompt('新建分类名称：', '') || '').trim();
      if (name) {
        const cat = { id: genSnippetId('cat'), name: name, collapsed: false, snippets: [] };
        snippetCategories.push(cat);
        saveSnippets();
        renderSnippetTree();
        fillSnippetCategoryOptions(cat.id);
      } else {
        fillSnippetCategoryOptions(snippetEditing && snippetEditing.catId);
      }
    }
  });

  document.getElementById('snippetSaveBtn').addEventListener('click', saveSnippetFromModal);
  document.getElementById('snippetDeleteBtn').addEventListener('click', deleteSnippetFromModal);
  document.getElementById('snippetCopyBtn').addEventListener('click', function() {
    const content = document.getElementById('snippetContentInput').value;
    copyTextToClipboard(content);
    showDbToast('已复制');
  });
  document.getElementById('snippetInsertBtn').addEventListener('click', function() {
    const content = document.getElementById('snippetContentInput').value;
    if (insertSnippetToActiveEditor(content)) {
      document.getElementById('snippetModal').classList.remove('active');
    }
  });
}

function fillSnippetCategoryOptions(selectedCatId) {
  const sel = document.getElementById('snippetCategorySelect');
  if (!sel) return;
  let html = '';
  snippetCategories.forEach(c => {
    html += '<option value="' + c.id + '">' + escapeHtml(c.name) + '</option>';
  });
  html += '<option value="__new__">＋ 新建分类…</option>';
  sel.innerHTML = html;
  if (selectedCatId) sel.value = selectedCatId;
}

function openSnippetModal(catId, snippetId) {
  const modal = document.getElementById('snippetModal');
  if (!modal) return;

  // 新建片段且无分类时，自动建一个“未分类”
  if (!snippetId && snippetCategories.length === 0) {
    snippetCategories.push({ id: genSnippetId('cat'), name: '未分类', collapsed: false, snippets: [] });
    saveSnippets();
    renderSnippetTree();
  }

  snippetEditing = snippetId ? { catId: catId, snippetId: snippetId } : null;

  const nameInput = document.getElementById('snippetNameInput');
  const typeSelect = document.getElementById('snippetTypeSelect');
  const contentInput = document.getElementById('snippetContentInput');
  const title = document.getElementById('snippetModalTitle');
  const deleteBtn = document.getElementById('snippetDeleteBtn');

  if (snippetId) {
    const cat = findSnippetCategory(catId);
    const snip = cat && (cat.snippets || []).find(s => s.id === snippetId);
    if (!snip) return;
    title.textContent = '编辑 SQL 文件';
    nameInput.value = snip.name || '';
    typeSelect.value = snip.type || 'sql';
    contentInput.value = snip.content || '';
    fillSnippetCategoryOptions(catId);
    deleteBtn.style.display = '';
  } else {
    title.textContent = '新建 SQL 文件';
    nameInput.value = '';
    typeSelect.value = 'sql';
    contentInput.value = '';
    fillSnippetCategoryOptions(catId || (snippetCategories[0] && snippetCategories[0].id));
    deleteBtn.style.display = 'none';
  }

  modal.classList.add('active');
  setTimeout(() => nameInput.focus(), 0);
}

function saveSnippetFromModal() {
  const name = document.getElementById('snippetNameInput').value.trim();
  const type = document.getElementById('snippetTypeSelect').value;
  const content = document.getElementById('snippetContentInput').value;
  const targetCatId = document.getElementById('snippetCategorySelect').value;

  if (!name) { alert('请填写名称'); return; }
  if (!targetCatId || targetCatId === '__new__') { alert('请选择分类'); return; }

  const targetCat = findSnippetCategory(targetCatId);
  if (!targetCat) { alert('分类不存在'); return; }
  if (!Array.isArray(targetCat.snippets)) targetCat.snippets = [];

  if (snippetEditing) {
    // 编辑：可能跨分类移动
    const fromCat = findSnippetCategory(snippetEditing.catId);
    const snip = fromCat && (fromCat.snippets || []).find(s => s.id === snippetEditing.snippetId);
    if (!snip) return;
    snip.name = name;
    snip.type = type;
    snip.content = content;
    snip.updatedAt = Date.now();
    if (fromCat !== targetCat) {
      fromCat.snippets = fromCat.snippets.filter(s => s.id !== snip.id);
      targetCat.snippets.push(snip);
    }
  } else {
    targetCat.snippets.push({
      id: genSnippetId('snip'),
      name: name,
      type: type,
      content: content,
      updatedAt: Date.now(),
    });
  }

  saveSnippets();
  renderSnippetTree();
  document.getElementById('snippetModal').classList.remove('active');
  showDbToast('已保存');
}

function deleteSnippetFromModal() {
  if (!snippetEditing) return;
  if (!confirm('确定删除这个 SQL 文件？')) return;
  const cat = findSnippetCategory(snippetEditing.catId);
  if (cat) cat.snippets = (cat.snippets || []).filter(s => s.id !== snippetEditing.snippetId);
  saveSnippets();
  renderSnippetTree();
  document.getElementById('snippetModal').classList.remove('active');
  showDbToast('已删除');
}

/** 把片段内容写入当前激活标签的查询编辑器 */
function insertSnippetToActiveEditor(content) {
  const tab = tabs.find(t => t.id === activeTabId);
  if (!tab) {
    showDbToast('请先打开一个查询标签');
    return false;
  }
  if (tab.editor && typeof tab.editor.setValue === 'function') {
    tab.editor.setValue(content);
    if (typeof tab.editor.focus === 'function') tab.editor.focus();
  } else {
    const ta = document.getElementById(tab.id + '_sqlQueryInput');
    if (ta) {
      ta.value = content;
      ta.focus();
    } else {
      showDbToast('当前标签不支持插入');
      return false;
    }
  }
  showDbToast('已插入到编辑器');
  return true;
}

function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
      return;
    }
  } catch (_) { /* fall through */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (_) { /* ignore */ }
  document.body.removeChild(ta);
}

// ---- 片段 / 分类 右键菜单 ----

function buildSnippetMenu(e, items) {
  document.querySelector('.connection-context-menu')?.remove();
  const menu = document.createElement('div');
  menu.className = 'connection-context-menu';
  menu.style.cssText = 'position: fixed; left: ' + e.pageX + 'px; top: ' + e.pageY + 'px;'
    + ' z-index: 1000; background: var(--bg-primary); border: 1px solid var(--border-color);'
    + ' border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,0.15); padding: 4px 0; min-width: 150px;';
  items.forEach(it => {
    const el = document.createElement('div');
    el.className = 'menu-item' + (it.danger ? ' danger' : '');
    el.textContent = it.label;
    el.style.cssText = 'padding: 8px 12px; cursor: pointer; font-size: 13px;';
    el.addEventListener('mouseenter', function() { this.style.background = 'var(--bg-hover)'; });
    el.addEventListener('mouseleave', function() { this.style.background = 'transparent'; });
    el.addEventListener('click', function() { menu.remove(); it.onClick(); });
    menu.appendChild(el);
  });
  document.body.appendChild(menu);
  const close = function() { menu.remove(); document.removeEventListener('click', close); };
  setTimeout(() => document.addEventListener('click', close), 100);
}

function showSnippetCategoryMenu(e, catId) {
  buildSnippetMenu(e, [
    { label: '新建文件', onClick: () => openSnippetModal(catId, null) },
    { label: '重命名分类', onClick: () => {
      const cat = findSnippetCategory(catId);
      if (!cat) return;
      const name = (prompt('重命名分类：', cat.name) || '').trim();
      if (name) { cat.name = name; saveSnippets(); renderSnippetTree(); }
    } },
    { label: '删除分类', danger: true, onClick: () => {
      const cat = findSnippetCategory(catId);
      if (!cat) return;
      const n = (cat.snippets || []).length;
      if (!confirm('确定删除分类「' + cat.name + '」' + (n ? '及其中 ' + n + ' 个文件' : '') + '？')) return;
      snippetCategories = snippetCategories.filter(c => c.id !== catId);
      saveSnippets();
      renderSnippetTree();
    } },
  ]);
}

function showSnippetItemMenu(e, catId, snippetId) {
  const cat = findSnippetCategory(catId);
  const snip = cat && (cat.snippets || []).find(s => s.id === snippetId);
  if (!snip) return;
  buildSnippetMenu(e, [
    { label: '插入到编辑器', onClick: () => insertSnippetToActiveEditor(snip.content || '') },
    { label: '复制内容', onClick: () => { copyTextToClipboard(snip.content || ''); showDbToast('已复制'); } },
    { label: '编辑', onClick: () => openSnippetModal(catId, snippetId) },
    { label: '删除', danger: true, onClick: () => {
      if (!confirm('确定删除「' + snip.name + '」？')) return;
      cat.snippets = (cat.snippets || []).filter(s => s.id !== snippetId);
      saveSnippets();
      renderSnippetTree();
    } },
  ]);
}

function initConnectionModal() {
  const modal = document.getElementById('connectionModal');
  const newConnectionBtn = document.getElementById('newConnectionBtn');
  const cancelBtn = document.getElementById('cancelConnection');
  const saveBtn = document.getElementById('saveConnection');
  const saveConfigBtn = document.getElementById('saveConfigBtn');
  const dbTypeSelect = document.getElementById('dbType');
  const connectionNameInput = document.getElementById('connectionName');
  const connectionUrlInput = document.getElementById('connectionUrl');
  const savedConnectionSelect = document.getElementById('savedConnectionSelect');
  
  let savedConnectionsCache = [];
  
  async function loadSavedConnections() {
    try {
      const { invoke } = getTauriApi();
      savedConnectionsCache = await invoke('load_db_connection_configs');
      savedConnectionSelect.innerHTML = '<option value="">选择一项…</option>';
      savedConnectionsCache.forEach((conn, index) => {
        const option = document.createElement('option');
        option.value = index;
        option.textContent = conn.name;
        option.dataset.dbType = conn.db_type;
        option.dataset.url = conn.url;
        savedConnectionSelect.appendChild(option);
      });
    } catch (error) {
      console.error('加载已保存配置失败:', error);
      savedConnectionsCache = [];
      savedConnectionSelect.innerHTML = '<option value="">选择一项…</option>';
    }
  }
  
  loadSavedConnections();
  
  savedConnectionSelect.addEventListener('change', function() {
    if (this.value !== '') {
      const selectedConn = savedConnectionsCache[parseInt(this.value)];
      if (selectedConn) {
        dbTypeSelect.value = selectedConn.db_type;
        connectionNameInput.value = selectedConn.name;
        connectionUrlInput.value = selectedConn.url;
      }
    } else {
      connectionNameInput.value = '';
      connectionUrlInput.value = '';
    }
  });
  
  newConnectionBtn.addEventListener('click', function() {
    modal.classList.add('active');
    connectionNameInput.value = '';
    connectionUrlInput.value = '';
    savedConnectionSelect.value = '';
    loadSavedConnections();
  });
  
  cancelBtn.addEventListener('click', function() {
    modal.classList.remove('active');
  });
  
  modal.addEventListener('click', function(e) {
    if (e.target === modal) {
      modal.classList.remove('active');
    }
  });
  
  saveConfigBtn.addEventListener('click', async function() {
    const dbType = dbTypeSelect.value;
    const name = connectionNameInput.value.trim();
    const url = connectionUrlInput.value.trim();
    
    if (!name || !url) {
      alert('请填写连接名称和连接URL');
      return;
    }
    
    const existingIndex = savedConnectionsCache.findIndex(c => c.name === name);
    if (existingIndex >= 0) {
      if (!confirm('已存在同名配置，是否覆盖？')) {
        return;
      }
    }
    
    try {
      const { invoke } = getTauriApi();
      await invoke('save_db_connection_config', {
        config: {
          name: name,
          db_type: dbType,
          url: url
        }
      });
      await loadSavedConnections();
      alert('配置已保存');
    } catch (error) {
      console.error('保存配置失败:', error);
      alert('保存配置失败: ' + error);
    }
  });
  
  saveBtn.addEventListener('click', async function() {
    const dbType = dbTypeSelect.value;
    const name = connectionNameInput.value.trim();
    const url = connectionUrlInput.value.trim();
    
    if (!name || !url) {
      alert('请填写连接名称和连接URL');
      return;
    }
    
    saveBtn.disabled = true;
    const origText = saveBtn.textContent;
    saveBtn.innerHTML = '<span class="db-spinner db-spinner--sm"></span> 连接中…';
    try {
      await saveConnectionToBackend(dbType, name, url);
      modal.classList.remove('active');
    } catch (err) {
      alert('连接失败: ' + err);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = origText;
    }
  });
  
  dbTypeSelect.addEventListener('change', function() {
    const type = this.value;
    if (type === 'mysql') {
      connectionUrlInput.placeholder = '例如：mysql://user:pass@localhost:3306/dbname';
    } else if (type === 'redis') {
      connectionUrlInput.placeholder = '例如：redis://localhost:6379';
    } else if (type === 'postgres' || type === 'postgresql') {
      connectionUrlInput.placeholder = '例如：postgres://user:pass@localhost:5432/dbname（默认 db 必填）';
    }
  });
}

async function saveConnectionToBackend(dbType, name, url) {
  const { invoke } = getTauriApi();
  await invoke('save_connection', {
    dbType: dbType,
    name: name,
    url: url
  });
  console.log('连接保存成功');
  await loadConnections();
}

async function loadConnections() {
  try {
    const { invoke } = getTauriApi();
    const connections = await invoke('get_connections');
    updateConnectionTree(connections);
  } catch (error) {
    console.error('加载连接时出错:', error);
  }
}

function updateConnectionTree(connections) {
  connectionsData = connections;
  const connectionTree = document.querySelector('.connection-tree');
  connectionTree.innerHTML = '';
  
  connections.forEach(conn => {
    const connectionItem = document.createElement('div');
    connectionItem.className = 'connection-item';
    if (offlineConnectionIds.has(conn.id)) {
      connectionItem.classList.add('offline');
    }
    connectionItem.dataset.connectionId = conn.id;
    connectionItem.dataset.dbType = conn.db_type;
    
    const connectionHeader = document.createElement('div');
    connectionHeader.className = 'connection-header';
    connectionHeader.innerHTML = `
      <svg class="icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polygon points="6 9 12 15 18 9"></polygon>
      </svg>
      <svg class="connection-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M5 12.55a11 11 0 0 1 14.08 0"></path>
        <path d="M1.42 9a16 16 0 0 1 21.16 0"></path>
        <path d="M8.53 16.11a6 6 0 0 1 6.95 0"></path>
        <line x1="12" y1="20" x2="12.01" y2="20"></line>
      </svg>
      <span class="connection-name">${conn.name}</span>
      <span class="connection-type-badge">${conn.db_type.toUpperCase()}</span>
    `;
    
    const databaseList = document.createElement('div');
    databaseList.className = 'database-list';
    
    // Restore expanded state and cached databases
    if (expandedConnectionIds.has(conn.id)) {
      connectionItem.classList.add('expanded');
      connectionHeader.classList.add('expanded');
      if (loadedDatabasesCache.has(conn.id)) {
        renderCachedDatabases(conn.id, databaseList, conn.db_type);
      }
    }
    
    let _dbLoading = false;
    connectionHeader.addEventListener('click', async function() {
      if (_dbLoading) return;
      const willExpand = !connectionItem.classList.contains('expanded');
      connectionItem.classList.toggle('expanded');
      connectionHeader.classList.toggle('expanded');
      
      if (willExpand) {
        expandedConnectionIds.add(conn.id);
        if (databaseList.children.length === 0) {
          if (loadedDatabasesCache.has(conn.id)) {
            renderCachedDatabases(conn.id, databaseList, conn.db_type);
          } else {
            _dbLoading = true;
            try {
              await loadDatabases(conn.id, databaseList, conn.db_type);
            } finally {
              _dbLoading = false;
            }
          }
        }
      } else {
        expandedConnectionIds.delete(conn.id);
      }
    });
    
    connectionHeader.addEventListener('contextmenu', function(e) {
      e.preventDefault();
      showConnectionContextMenu(e, conn);
    });
    
    connectionItem.appendChild(connectionHeader);
    connectionItem.appendChild(databaseList);
    connectionTree.appendChild(connectionItem);
  });
}

async function loadDatabases(connectionId, container, dbType) {
  const loadingRow = document.createElement('div');
  loadingRow.className = 'tree-loading-row';
  loadingRow.innerHTML = '<span class="db-spinner db-spinner--sm"></span> 加载数据库列表…';
  container.appendChild(loadingRow);
  try {
    const { invoke } = getTauriApi();
    const databases = await invoke('get_databases', { connectionId: connectionId });
    container.removeChild(loadingRow);
    loadedDatabasesCache.set(connectionId, databases || []);
    if (!databases || databases.length === 0) {
      const emptyRow = document.createElement('div');
      emptyRow.className = 'tree-loading-row';
      emptyRow.textContent = '暂无数据库';
      container.appendChild(emptyRow);
      return;
    }
    databases.forEach(db => {
      const databaseItem = createDatabaseItem(db, connectionId, dbType);
      container.appendChild(databaseItem);
    });
  } catch (error) {
    console.error('加载数据库时出错:', error);
    if (loadingRow.parentNode) container.removeChild(loadingRow);
    const errRow = document.createElement('div');
    errRow.className = 'tree-error-row';
    errRow.textContent = '加载失败: ' + error;
    container.appendChild(errRow);
  }
}

function renderCachedDatabases(connectionId, container, dbType) {
  const cached = loadedDatabasesCache.get(connectionId) || [];
  container.innerHTML = '';
  if (cached.length === 0) {
    const emptyRow = document.createElement('div');
    emptyRow.className = 'tree-loading-row';
    emptyRow.textContent = '暂无数据库';
    container.appendChild(emptyRow);
    return;
  }
  cached.forEach(db => {
    const databaseItem = createDatabaseItem(db, connectionId, dbType);
    container.appendChild(databaseItem);
  });
}

function createDatabaseItem(db, connectionId, dbType) {
  const databaseItem = document.createElement('div');
  databaseItem.className = 'database-item';
  databaseItem.dataset.connectionId = String(connectionId);
  databaseItem.dataset.dbName = db.name;
  databaseItem.dataset.dbType = dbType;
  
  const databaseHeader = document.createElement('div');
  databaseHeader.className = 'database-header';
  
  if (dbType === 'redis') {
    databaseHeader.innerHTML = `
      <svg class="icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="visibility: hidden;">
        <polygon points="6 9 12 15 18 9"></polygon>
      </svg>
      <svg class="database-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <ellipse cx="12" cy="5" rx="9" ry="3"></ellipse>
        <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path>
        <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path>
      </svg>
      <span class="database-name">${db.name}</span>
    `;
  } else {
    databaseHeader.innerHTML = `
      <svg class="icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polygon points="6 9 12 15 18 9"></polygon>
      </svg>
      <span class="database-name">${db.name}</span>
    `;
  }
  
  const tableList = document.createElement('div');
  tableList.className = 'table-list';
  
  if (dbType === 'redis') {
    databaseHeader.style.cursor = 'pointer';
    databaseHeader.addEventListener('click', function(e) {
      e.stopPropagation();
      createRedisConsoleTab(connectionId, db.name);
    });
  } else {
    // PG 非默认 db 标记初始是否已加载，用于决定要不要 lazy 拉表
    if (dbType === 'postgres' || dbType === 'postgresql') {
      databaseItem.dataset.pgTablesLoaded = (db.tables && db.tables.length > 0) ? 'true' : 'false';
    }
    databaseHeader.addEventListener('click', function(e) {
      if (e.target.closest('.table-item')) return;
      const willExpand = !databaseItem.classList.contains('expanded');
      databaseItem.classList.toggle('expanded');
      databaseHeader.classList.toggle('expanded');
      if (willExpand && (dbType === 'postgres' || dbType === 'postgresql')
          && databaseItem.dataset.pgTablesLoaded !== 'true') {
        lazyLoadPgTables(databaseItem, tableList, connectionId, db.name);
      }
    });
  }

  // 数据库节点右键：刷新该 db 的表列表（覆盖 MySQL / PG / Redis）
  databaseHeader.addEventListener('contextmenu', function(e) {
    e.preventDefault();
    e.stopPropagation();
    showDatabaseContextMenu(e, connectionId, dbType, db.name, databaseItem, tableList);
  });
  
  if (db.tables && db.tables.length > 0) {
    db.tables.forEach(tableName => {
      appendTableItem(tableList, connectionId, db.name, tableName);
    });
  }
  
  databaseItem.appendChild(databaseHeader);
  databaseItem.appendChild(tableList);
  
  return databaseItem;
}

function appendTableItem(tableList, connectionId, dbName, tableName) {
  const tableItem = document.createElement('div');
  tableItem.className = 'table-item';
  tableItem.dataset.connectionId = String(connectionId);
  tableItem.dataset.dbName = dbName;
  tableItem.dataset.tableName = tableName;
  tableItem.innerHTML = `
    <svg class="table-icon" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
    </svg>
    <span class="table-name">${escapeHtml(tableName)}</span>
  `;
  
  tableItem.addEventListener('click', function() {
    document.querySelectorAll('.table-item.selected').forEach(item => {
      item.classList.remove('selected');
    });
    tableItem.classList.add('selected');
    createDataTab(connectionId, dbName, tableName);
  });
  
  tableItem.addEventListener('contextmenu', function(e) {
    e.preventDefault();
    document.querySelectorAll('.table-item.selected').forEach(item => {
      item.classList.remove('selected');
    });
    tableItem.classList.add('selected');
    showTableContextMenu(e, connectionId, dbName, tableName);
  });
  
  tableList.appendChild(tableItem);
}

/**
 * PostgreSQL 的非默认 database 在初始 get_databases 时不预填表列表，
 * 用户展开时调此函数 lazy 加载。
 */
async function lazyLoadPgTables(databaseItem, tableList, connectionId, dbName) {
  if (databaseItem.dataset.pgTablesLoaded === 'true' || databaseItem.dataset.pgTablesLoaded === 'loading') {
    return;
  }
  databaseItem.dataset.pgTablesLoaded = 'loading';
  
  const loadingRow = document.createElement('div');
  loadingRow.className = 'tree-loading-row';
  loadingRow.innerHTML = '<span class="db-spinner db-spinner--sm"></span> 加载表列表…';
  tableList.appendChild(loadingRow);
  
  try {
    const { invoke } = getTauriApi();
    const tables = await invoke('get_pg_tables', {
      connectionId: connectionId,
      dbName: dbName,
    });
    tableList.innerHTML = '';
    
    const cached = loadedDatabasesCache.get(connectionId);
    if (Array.isArray(cached)) {
      const target = cached.find(d => d.name === dbName);
      if (target) target.tables = tables || [];
    }
    
    (tables || []).forEach(t => appendTableItem(tableList, connectionId, dbName, t));
    databaseItem.dataset.pgTablesLoaded = 'true';
  } catch (err) {
    tableList.innerHTML = '';
    const errRow = document.createElement('div');
    errRow.className = 'tree-loading-row';
    errRow.style.color = '#ef4444';
    errRow.textContent = '加载表失败: ' + err;
    tableList.appendChild(errRow);
    databaseItem.dataset.pgTablesLoaded = 'false';
  }
}

function generateTabId() {
  return 'tab_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
}

function createRedisConsoleTab(connectionId, dbName) {
  const tabId = generateTabId();
  const tabTitle = `${dbName} - Redis控制台`;
  
  const tabItem = document.createElement('div');
  tabItem.className = 'tab-item';
  tabItem.setAttribute('data-tab-id', tabId);
  tabItem.innerHTML = `
    <span>${tabTitle}</span>
    <button class="btn-icon close-tab">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="18" y1="6" x2="6" y2="18"></line>
        <line x1="6" y1="6" x2="18" y2="18"></line>
      </svg>
    </button>
  `;
  
  const tabPane = document.createElement('div');
  tabPane.className = 'tab-pane';
  tabPane.id = tabId;
  tabPane.innerHTML = `
    <div class="table-structure">
      <div class="sql-query-container">
        <div class="sql-exec-row">
          <div class="unified-input-group">
            <div class="sql-input-wrapper">
              <textarea id="${tabId}_sqlQueryInput" class="sql-query-input" placeholder="输入 Redis 命令，例如: KEYS *"></textarea>
            </div>
          </div>
          <div class="sql-buttons">
            <button class="btn btn-primary btn-sm" id="${tabId}_executeSqlBtn">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polygon points="5 3 19 12 5 21 5 3"></polygon>
              </svg>
              执行
            </button>
            <button class="btn btn-secondary btn-sm" id="${tabId}_historySqlBtn">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="10"></circle>
                <polyline points="12 6 12 12 16 14"></polyline>
              </svg>
              历史
            </button>
            <button class="btn btn-secondary btn-sm" id="${tabId}_fieldsBtn">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="3" width="7" height="7"></rect>
                <rect x="14" y="3" width="7" height="7"></rect>
                <rect x="14" y="14" width="7" height="7"></rect>
                <rect x="3" y="14" width="7" height="7"></rect>
              </svg>
              字段
            </button>
          </div>
        </div>
      </div>
      <div class="table-container">
        <table class="structure-table" id="${tabId}_dataTable">
          <thead>
            <tr id="${tabId}_dataHeaderRow">
              <th>命令</th>
              <th>结果</th>
            </tr>
          </thead>
          <tbody id="${tabId}_dataBody">
            <tr>
              <td style="text-align:center;" colspan="2">请输入 Redis 命令并点击执行</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="data-footer">
        <div class="data-status-bar" id="${tabId}_dataStatus">请输入 Redis 命令</div>
      </div>
    </div>
  `;
  
  tabs.push({
    id: tabId,
    type: 'redis',
    connectionId: connectionId,
    dbName: dbName,
    tableName: dbName,
    title: tabTitle,
    element: tabItem,
    content: tabPane
  });
  
  document.getElementById('tabNav').appendChild(tabItem);
  document.getElementById('tabContent').appendChild(tabPane);
  
  activateTab(tabId);
  
  initTabSqlQuery(tabId, 'redis');
  
  return tabId;
}

function showDatabaseContextMenu(e, connectionId, dbType, dbName, databaseItem, tableList) {
  document.querySelector('.connection-context-menu')?.remove();

  const menu = document.createElement('div');
  menu.className = 'connection-context-menu';
  menu.style.cssText = `
    position: fixed;
    left: ${e.pageX}px;
    top: ${e.pageY}px;
    z-index: 1000;
    background: var(--bg-primary);
    border: 1px solid var(--border-color);
    border-radius: 4px;
    box-shadow: 0 2px 8px rgba(0,0,0,0.15);
    padding: 4px 0;
    min-width: 160px;
  `;
  // Redis 的库不像 MySQL/PG 那样真实存在；这里允许用户「移除虚拟数据库声明」，
  // 只清掉树里的展示项，不动 Redis 实际数据。
  const removeItem = dbType === 'redis' && dbName !== 'db0'
    ? `
      <div class="menu-divider"></div>
      <div class="menu-item danger" data-action="remove-virtual-db" title="仅从树里移除该虚拟数据库展示，不删除 Redis 中的任何 key">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"></path>
        </svg>
        移除虚拟数据库
      </div>
    `
    : '';
  menu.innerHTML = `
    <div class="menu-item" data-action="refresh-tables" title="重新拉取该库下的表列表">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="1 4 1 10 7 10"></polyline>
        <polyline points="23 20 23 14 17 14"></polyline>
        <path d="M3.51 15a9 9 0 0 0 14.85 3.36L23 14"></path>
        <path d="M20.49 9a9 9 0 0 0-14.85-3.36L1 10"></path>
      </svg>
      刷新表列表
    </div>
    ${removeItem}
  `;
  menu.querySelectorAll('.menu-item').forEach(item => {
    item.style.cssText = 'padding: 8px 12px; cursor: pointer; display: flex; align-items: center; gap: 8px; font-size: 13px;';
    item.addEventListener('mouseenter', function() { this.style.background = 'var(--bg-hover)'; });
    item.addEventListener('mouseleave', function() { this.style.background = 'transparent'; });
  });
  document.body.appendChild(menu);

  menu.querySelector('[data-action="refresh-tables"]').addEventListener('click', async function() {
    menu.remove();
    if (!databaseItem.classList.contains('expanded')) {
      databaseItem.classList.add('expanded');
      databaseItem.querySelector('.database-header')?.classList.add('expanded');
    }
    tableList.innerHTML = '<div class="tree-loading-row"><span class="db-spinner db-spinner--sm"></span> 正在刷新表列表...</div>';
    try {
      const { invoke } = getTauriApi();
      if (dbType === 'postgres' || dbType === 'postgresql') {
        // PG 走现有的 lazy 加载路径，逻辑里会清空并重填 tableList
        databaseItem.dataset.pgTablesLoaded = 'false';
        await lazyLoadPgTables(databaseItem, tableList, connectionId, dbName);
      } else {
        // MySQL / Redis 的表列表是跟随 get_databases 一起返回的；
        // 这里重新拉一次整个连接的库列表，然后从中抽出对应 db 的 tables。
        const databases = await invoke('get_databases', { connectionId: connectionId });
        loadedDatabasesCache.set(connectionId, databases || []);
        const match = (databases || []).find(d => d.name === dbName);
        tableList.innerHTML = '';
        if (!match) {
          tableList.innerHTML = '<div class="tree-loading-row">该数据库已不存在</div>';
        } else if (!match.tables || match.tables.length === 0) {
          tableList.innerHTML = '<div class="tree-loading-row">暂无表</div>';
        } else {
          match.tables.forEach(t => appendTableItem(tableList, connectionId, dbName, t));
        }
      }
      showDbToast('已刷新');
    } catch (err) {
      tableList.innerHTML = '<div class="tree-error-row">刷新失败: ' + escapeHtml(String(err)) + '</div>';
      showDbToast('刷新失败：' + String(err));
    }
  });

  menu.querySelector('[data-action="remove-virtual-db"]')?.addEventListener('click', async function() {
    menu.remove();
    if (!confirm(`确定从树里移除「${dbName}」？\n该操作不会删除 Redis 中的任何 key，只是停止在树里展示这个虚拟数据库。`)) {
      return;
    }
    try {
      const { invoke } = getTauriApi();
      await invoke('remove_redis_database', { connectionId: connectionId, dbName: dbName });
      // 直接把节点从 DOM 摘掉，避免还得重拉一次
      databaseItem.remove();
      // 同步更新本地缓存，下次展开不会再出现
      const cached = loadedDatabasesCache.get(connectionId) || [];
      loadedDatabasesCache.set(connectionId, cached.filter(d => d.name !== dbName));
      showDbToast(`已移除「${dbName}」`);
    } catch (err) {
      showDbToast('移除失败: ' + String(err));
    }
  });

  const closeMenu = function() { menu.remove(); document.removeEventListener('click', closeMenu); };
  setTimeout(() => document.addEventListener('click', closeMenu), 100);
}

function showConnectionContextMenu(e, conn) {
  const existingMenu = document.querySelector('.connection-context-menu');
  if (existingMenu) {
    existingMenu.remove();
  }
  
  const menu = document.createElement('div');
  menu.className = 'connection-context-menu';
  menu.style.cssText = `
    position: fixed;
    left: ${e.pageX}px;
    top: ${e.pageY}px;
    z-index: 1000;
    background: var(--bg-primary);
    border: 1px solid var(--border-color);
    border-radius: 4px;
    box-shadow: 0 2px 8px rgba(0,0,0,0.15);
    padding: 4px 0;
    min-width: 150px;
  `;
  
  let menuItems = '';
  
  if (conn.db_type === 'redis') {
    menuItems = `
      <div class="menu-item" data-action="add-database">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
        新建数据库
      </div>
      <div class="menu-divider"></div>
    `;
  }
  
  menuItems += `
    <div class="menu-item" data-action="refresh-databases" title="重新拉取数据库 / 表列表（探活只做心跳，新建的表要靠这里刷出来）">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="1 4 1 10 7 10"></polyline>
        <polyline points="23 20 23 14 17 14"></polyline>
        <path d="M3.51 15a9 9 0 0 0 14.85 3.36L23 14"></path>
        <path d="M20.49 9a9 9 0 0 0-14.85-3.36L1 10"></path>
      </svg>
      刷新数据库列表
    </div>
    <div class="menu-item" data-action="reconnect">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="23 4 23 10 17 10"></polyline>
        <polyline points="1 20 1 14 7 14"></polyline>
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"></path>
        <path d="M20.49 15a9 9 0 0 1-14.85 3.36L1 14"></path>
      </svg>
      重新连接
    </div>
    <div class="menu-item danger" data-action="disconnect">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M18.36 6.64a9 9 0 1 1-12.73 0"></path>
        <line x1="12" y1="2" x2="12" y2="12"></line>
      </svg>
      断开连接
    </div>
  `;
  
  menu.innerHTML = menuItems;
  
  document.body.appendChild(menu);
  
  menu.querySelectorAll('.menu-item').forEach(item => {
    item.style.cssText = `
      padding: 8px 12px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
    `;
    
    item.addEventListener('mouseenter', function() {
      this.style.background = 'var(--bg-hover)';
    });
    
    item.addEventListener('mouseleave', function() {
      this.style.background = 'transparent';
    });
  });
  
  menu.querySelector('[data-action="add-database"]')?.addEventListener('click', async function() {
    const dbName = prompt('请输入数据库名称（例如：db1）:');
    if (dbName) {
      try {
        const { invoke } = getTauriApi();
        await invoke('add_redis_database', {
          connectionId: conn.id,
          dbName: dbName
        });
        
        const connectionItem = document.querySelector(`[data-connection-id="${conn.id}"]`);
        if (connectionItem) {
          const databaseList = connectionItem.querySelector('.database-list');
          databaseList.innerHTML = '';
          await loadDatabases(conn.id, databaseList, 'redis');
        }
      } catch (error) {
        alert('添加数据库失败: ' + error);
      }
    }
    menu.remove();
  });

  menu.querySelector('[data-action="refresh-databases"]')?.addEventListener('click', async function() {
    menu.remove();
    showDbToast('正在刷新数据库列表…');
    const connectionItem = document.querySelector(`[data-connection-id="${conn.id}"]`);
    const databaseList = connectionItem ? connectionItem.querySelector('.database-list') : null;
    loadedDatabasesCache.delete(conn.id);
    if (!databaseList) return;
    // 若连接树未展开，展开它好看到新结果
    if (connectionItem && !connectionItem.classList.contains('expanded')) {
      connectionItem.classList.add('expanded');
      expandedConnectionIds.add(conn.id);
    }
    // 注意：先清空，loadDatabases 自己会 append 一个临时 loading 行并在结束时移除；
    // 如果这里再塞一个 spinner，loadDatabases 不会替我们清理，结果就是永远转圈。
    databaseList.innerHTML = '';
    try {
      await loadDatabases(conn.id, databaseList, conn.db_type);
      showDbToast('已刷新');
    } catch (err) {
      showDbToast('刷新失败：' + String(err));
    }
  });

  menu.querySelector('[data-action="reconnect"]')?.addEventListener('click', async function() {
    menu.remove();
    showDbToast('正在重新连接...');
    try {
      const { invoke } = getTauriApi();
      const result = await invoke('reconnect_connection', { connectionId: conn.id });
      loadedDatabasesCache.delete(conn.id);
      const connectionItem = document.querySelector(`[data-connection-id="${conn.id}"]`);
      if (connectionItem) {
        const databaseList = connectionItem.querySelector('.database-list');
        if (databaseList) {
          databaseList.innerHTML = '';
          if (connectionItem.classList.contains('expanded')) {
            databaseList.innerHTML = '<div class="tree-loading-row"><span class="db-spinner db-spinner--sm"></span> 正在刷新数据库列表...</div>';
            await new Promise(function(resolve) {
              requestAnimationFrame(resolve);
            });
            databaseList.innerHTML = '';
            await loadDatabases(conn.id, databaseList, conn.db_type);
          }
        }
      }
      showDbToast(result || '重新连接成功');
    } catch (error) {
      alert('重新连接失败: ' + error);
    }
  });
  
  menu.querySelector('[data-action="disconnect"]')?.addEventListener('click', async function() {
    if (confirm('确定要断开此连接吗？')) {
      try {
        const { invoke } = getTauriApi();
        await invoke('delete_connection', { connectionId: conn.id });
        loadedDatabasesCache.delete(conn.id);
        expandedConnectionIds.delete(conn.id);
        await loadConnections();
      } catch (error) {
        alert('断开连接失败: ' + error);
      }
    }
    menu.remove();
  });
  
  const closeMenu = function() {
    menu.remove();
    document.removeEventListener('click', closeMenu);
  };
  
  setTimeout(() => {
    document.addEventListener('click', closeMenu);
  }, 100);
}

function createStructureTab(connectionId, dbName, tableName) {
  const tabId = generateTabId();
  const tabTitle = `${tableName} - 结构`;
  
  const tabItem = document.createElement('div');
  tabItem.className = 'tab-item';
  tabItem.setAttribute('data-tab-id', tabId);
  tabItem.innerHTML = `
    <span>${tabTitle}</span>
    <button class="btn-icon close-tab">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="18" y1="6" x2="6" y2="18"></line>
        <line x1="6" y1="6" x2="18" y2="18"></line>
      </svg>
    </button>
  `;
  
  const tabPane = document.createElement('div');
  tabPane.className = 'tab-pane';
  tabPane.id = tabId;
  tabPane.innerHTML = `
    <div class="table-structure">
      <div class="table-container">
        <table class="structure-table">
          <thead>
            <tr>
              <th>字段名</th>
              <th>数据类型</th>
              <th>长度</th>
              <th>约束</th>
              <th>默认值</th>
              <th>描述</th>
            </tr>
          </thead>
          <tbody id="${tabId}_structureBody">
            <tr>
              <td colspan="6" style="text-align:center;">加载中...</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
  
  tabs.push({
    id: tabId,
    type: 'structure',
    connectionId: connectionId,
    dbName: dbName,
    tableName: tableName,
    title: tabTitle,
    element: tabItem,
    content: tabPane
  });
  
  document.getElementById('tabNav').appendChild(tabItem);
  document.getElementById('tabContent').appendChild(tabPane);
  
  activateTab(tabId);
  
  loadTableStructure(connectionId, dbName, tableName, tabId);
  
  return tabId;
}

function createDataTab(connectionId, dbName, tableName) {
  const tabId = generateTabId();
  const tabTitle = `${tableName} - 数据`;
  
  const connection = getConnectionById(connectionId);
  const dbType = connection?.db_type || 'mysql';
  
  const tabItem = document.createElement('div');
  tabItem.className = 'tab-item';
  tabItem.setAttribute('data-tab-id', tabId);
  tabItem.innerHTML = `
    <span>${tabTitle}</span>
    <button class="btn-icon close-tab">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="18" y1="6" x2="6" y2="18"></line>
        <line x1="6" y1="6" x2="18" y2="18"></line>
      </svg>
    </button>
  `;
  
  const placeholder = dbType === 'redis' ? '输入 Redis 命令，例如: KEYS *' : '输入 SQL 查询语句...';
  const showQueryBuilder = dbType !== 'redis';
  
  const tabPane = document.createElement('div');
  tabPane.className = 'tab-pane';
  tabPane.id = tabId;
  tabPane.innerHTML = `
    <div class="table-structure">
      <div class="sql-query-container">
        ${showQueryBuilder ? `
        <div class="gui-toolbar">
          <button class="gui-chip" id="${tabId}_guiFieldsPickBtn" title="选择要查询的字段">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>
            <span id="${tabId}_guiFieldsSummary">所有字段</span>
          </button>
          <button class="gui-chip" id="${tabId}_guiAddWhereBtn" title="添加 WHERE 条件">+ WHERE</button>
          <button class="gui-chip" id="${tabId}_guiAddOrderBtn" title="添加 ORDER BY">+ ORDER</button>
          <span class="gui-toolbar-spacer"></span>
          <label class="gui-inline-field" title="不填表示不加 LIMIT 子句">
            LIMIT
            <input type="number" class="gui-limit-input" id="${tabId}_guiLimitInput" min="1" max="1000000" placeholder="不限">
          </label>
        </div>
        <div class="gui-rows-wrap" id="${tabId}_guiWhereRows"></div>
        <div class="gui-rows-wrap" id="${tabId}_guiOrderRows"></div>` : ''}
        <div class="sql-exec-row">
          <div class="unified-input-group">
            ${showQueryBuilder ? `<input type="text" class="ai-nl-input" id="${tabId}_aiNlInput" placeholder="AI · 自然语言（Enter 生成）" title="用自然语言描述要查的数据，按 Enter 调用 AI 生成 SQL">` : ''}
            <div class="sql-input-wrapper">
              <textarea id="${tabId}_sqlQueryInput" class="sql-query-input" placeholder="${placeholder}"></textarea>
            </div>
          </div>
          <div class="sql-buttons">
            <button class="btn btn-primary btn-sm" id="${tabId}_executeSqlBtn" title="执行 SQL 编辑器中的语句">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polygon points="5 3 19 12 5 21 5 3"></polygon>
              </svg>
              执行
            </button>
            <button class="btn btn-secondary btn-sm" id="${tabId}_historySqlBtn" title="历史记录">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="10"></circle>
                <polyline points="12 6 12 12 16 14"></polyline>
              </svg>
              历史
            </button>
            <button class="btn btn-secondary btn-sm" id="${tabId}_fieldsBtn" title="字段配置">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="3" y="3" width="7" height="7"></rect>
                <rect x="14" y="3" width="7" height="7"></rect>
                <rect x="14" y="14" width="7" height="7"></rect>
                <rect x="3" y="14" width="7" height="7"></rect>
              </svg>
              字段
            </button>
          </div>
        </div>
      </div>
      <div class="table-container">
        <table class="structure-table" id="${tabId}_dataTable">
          <thead>
            <tr id="${tabId}_dataHeaderRow">
              <th>-</th>
            </tr>
          </thead>
          <tbody id="${tabId}_dataBody">
            <tr>
              <td style="text-align:center;">加载中...</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="data-footer">
        <div class="data-status-bar" id="${tabId}_dataStatus">准备加载数据</div>
        <div class="data-pager" id="${tabId}_dataPager" hidden>
          <button class="btn btn-secondary btn-sm" data-page-action="first">首页</button>
          <button class="btn btn-secondary btn-sm" data-page-action="prev">上一页</button>
          <span class="data-page-info" id="${tabId}_pageInfo">第 1 页</span>
          <button class="btn btn-secondary btn-sm" data-page-action="next">下一页</button>
          <button class="btn btn-secondary btn-sm" data-page-action="last">末页</button>
          <label class="data-page-size">
            每页
            <select id="${tabId}_pageSizeSelect">
              <option value="50">50</option>
              <option value="100" selected>100</option>
              <option value="200">200</option>
              <option value="500">500</option>
            </select>
            行
          </label>
        </div>
      </div>
    </div>
  `;
  
  tabs.push({
    id: tabId,
    type: 'data',
    connectionId: connectionId,
    dbName: dbName,
    tableName: tableName,
    title: tabTitle,
    element: tabItem,
    content: tabPane,
    page: 1,
    pageSize: 100,
    total: 0,
    totalExact: false,
    totalPages: 1,
    canNextPage: false,
    // 查询构建器相关
    gui: null,    // 延迟初始化：{ selectColumns, where, orderBy, limit }
    editor: null, // CodeMirror 实例，initTabSqlQuery 内绑定
    columns: []   // 该表的字段名列表，loadTableData 拿到 structure 时填充
  });
  
  document.getElementById('tabNav').appendChild(tabItem);
  document.getElementById('tabContent').appendChild(tabPane);
  
  activateTab(tabId);
  
  initDataPager(tabId);
  // 先创建 SQL 编辑器和 GUI 控件（loadTableData 要往 editor 写 baseSql）
  initTabSqlQuery(tabId, dbType);
  if (dbType !== 'redis') {
    initGuiBuilder(tabId, dbType);
  }
  loadTableData(connectionId, dbName, tableName, tabId);
  
  return tabId;
}

function activateTab(tabId) {
  tabs.forEach(tab => {
    tab.element.classList.remove('active');
    tab.content.classList.remove('active');
  });
  
  const tab = tabs.find(t => t.id === tabId);
  if (tab) {
    tab.element.classList.add('active');
    tab.content.classList.add('active');
    activeTabId = tabId;
    
    syncSidebarSelection(tab);
  }
  updateTabNavScroll();
}

function syncSidebarSelection(tab) {
  document.querySelectorAll('.table-item.selected').forEach(item => {
    item.classList.remove('selected');
  });

  if (!tab || tab.connectionId == null || !tab.dbName || !tab.tableName) {
    return;
  }
  
  const tableItems = document.querySelectorAll('.table-item');
  for (const tableItem of tableItems) {
    if (isSameTableContext(tab, tableItem.dataset.connectionId, tableItem.dataset.dbName, tableItem.dataset.tableName)) {
      tableItem.classList.add('selected');
      
      const connectionItem = tableItem.closest('.connection-item');
      if (connectionItem && !connectionItem.classList.contains('expanded')) {
        connectionItem.classList.add('expanded');
        connectionItem.querySelector('.connection-header')?.classList.add('expanded');
        expandedConnectionIds.add(tab.connectionId);
      }

      const databaseItem = tableItem.closest('.database-item');
      if (databaseItem && !databaseItem.classList.contains('expanded')) {
        databaseItem.classList.add('expanded');
        databaseItem.querySelector('.database-header').classList.add('expanded');
      }
      
      tableItem.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      break;
    }
  }
}

function closeTab(tabId) {
  const tabIndex = tabs.findIndex(t => t.id === tabId);
  if (tabIndex !== -1) {
    const tab = tabs[tabIndex];
    
    tab.element.remove();
    tab.content.remove();
    
    tabs.splice(tabIndex, 1);
    
    if (activeTabId === tabId) {
      if (tabs.length > 0) {
        activateTab(tabs[tabs.length - 1].id);
      } else {
        activeTabId = null;
      }
    }
    updateTabNavScroll();
  }
}

function showTableContextMenu(e, connectionId, dbName, tableName) {
  const existingMenu = document.querySelector('.table-context-menu');
  if (existingMenu) {
    existingMenu.remove();
  }
  
  const menu = document.createElement('div');
  menu.className = 'table-context-menu';
  menu.style.position = 'fixed';
  menu.style.left = e.pageX + 'px';
  menu.style.top = e.pageY + 'px';
  menu.style.zIndex = '1000';
  menu.style.background = 'var(--bg-primary)';
  menu.style.border = '1px solid var(--border-color)';
  menu.style.borderRadius = '4px';
  menu.style.boxShadow = '0 2px 8px rgba(0,0,0,0.15)';
  menu.style.padding = '4px 0';
  
  menu.innerHTML = `
    <div class="menu-item" data-action="view-data">查看数据</div>
    <div class="menu-item" data-action="view-structure">查看表结构</div>
    <div class="menu-divider"></div>
    <div class="menu-item" data-action="refresh">刷新</div>
  `;
  
  document.body.appendChild(menu);
  
  menu.querySelectorAll('.menu-item').forEach(item => {
    item.addEventListener('click', function() {
      const action = this.getAttribute('data-action');
      switch (action) {
        case 'view-data':
          createDataTab(connectionId, dbName, tableName);
          break;
        case 'view-structure':
          createStructureTab(connectionId, dbName, tableName);
          break;
        case 'refresh':
          const activeTab = tabs.find(t => t.id === activeTabId);
          if (isSameTableContext(activeTab, connectionId, dbName, tableName)) {
            if (activeTab.type === 'data') {
              loadTableData(connectionId, dbName, tableName, activeTabId);
            } else {
              loadTableStructure(connectionId, dbName, tableName, activeTabId);
            }
          }
          break;
      }
      menu.remove();
    });
  });
  
  const closeMenu = function() {
    menu.remove();
    document.removeEventListener('click', closeMenu);
  };
  
  setTimeout(() => {
    document.addEventListener('click', closeMenu);
  }, 100);
}

async function loadTableStructure(connectionId, dbName, tableName, tabId) {
  const structureBody = document.getElementById(tabId + '_structureBody');
  
  structureBody.innerHTML = '<tr><td colspan="6"><div class="table-loading-overlay"><span class="db-spinner"></span> 加载表结构…</div></td></tr>';
  try {
    const { invoke } = getTauriApi();
    const structureData = await invoke('get_table_structure', { 
      connectionId, 
      dbName, 
      tableName 
    });
    
    renderTableStructure(structureData, structureBody);
  } catch (error) {
    console.error('加载表结构时出错:', error);
    structureBody.innerHTML = `
      <tr>
        <td colspan="6" style="text-align:center;color:var(--text-danger);">
          加载失败: ${escapeHtml(String(error))}
        </td>
      </tr>
    `;
  }
}

async function loadTableData(connectionId, dbName, tableName, tabId) {
  const dataHeaderRow = document.getElementById(tabId + '_dataHeaderRow');
  const dataBody = document.getElementById(tabId + '_dataBody');
  const execBtn = document.getElementById(tabId + '_executeSqlBtn');
  
  const connection = getConnectionById(connectionId);
  const dbType = connection?.db_type || 'mysql';
  const tabMeta = tabs.find(function(t) { return t.id === tabId; });
  const page = tabMeta && tabMeta.page ? tabMeta.page : 1;
  const pageSize = tabMeta && tabMeta.pageSize ? tabMeta.pageSize : 100;
  const offset = Math.max(0, (page - 1) * pageSize);
  
  const sqlInput = document.getElementById(tabId + '_sqlQueryInput');
  const editor = (tabMeta && tabMeta.editor) || null;
  
  if (dbType === 'redis') {
    if (editor) {
      editor.setValue('KEYS *');
    } else if (sqlInput) {
      sqlInput.value = 'KEYS *';
    }
    dataHeaderRow.innerHTML = `
      <th style="width: 30%;">命令</th>
      <th style="width: 70%;">结果</th>
    `;
    dataBody.innerHTML = `
      <tr>
        <td style="text-align:center;" colspan="2">请输入 Redis 命令并点击执行</td>
      </tr>
    `;
    setDataStatus(tabId, '请输入 Redis 命令');
    return;
  }
  
  // baseSql：tab 内"当前用于翻页的 SQL"。第一次进 tab 时初始化为 `SELECT * FROM tbl`，
  // 之后用户在编辑器执行 SELECT 类 SQL 时会更新到那条 SQL，翻页就跟着翻这条 SQL。
  const baseSql = (tabMeta && tabMeta.baseSql) || defaultBrowseSql(dbType, tableName);
  if (tabMeta) tabMeta.baseSql = baseSql;
  
  if (editor) {
    editor.setValue(baseSql);
  } else if (sqlInput) {
    sqlInput.value = baseSql;
  }
  
  dataHeaderRow.innerHTML = '<th>-</th>';
  dataBody.innerHTML = buildDataTableStatusRow(
    dataHeaderRow,
    '<div class="table-loading-overlay"><span class="db-spinner"></span> 加载数据中…</div>',
    { variant: 'muted' }
  );
  setDataStatus(tabId, '加载数据中...', 'loading');
  if (execBtn) execBtn.disabled = true;
  
  try {
    const { invoke } = getTauriApi();
    const [tableData, structure] = await Promise.all([
      invoke('execute_sql_paged', {
        connectionId: connectionId,
        dbName: dbName,
        sql: baseSql,
        limit: pageSize,
        offset: offset
      }),
      invoke('get_table_structure', {
        connectionId: connectionId,
        dbName: dbName,
        tableName: tableName
      })
    ]);
    if (tabMeta && Array.isArray(structure)) {
      tabMeta.primaryKeyColumns = structure
        .filter(function(f) {
          return f.constraints && String(f.constraints).indexOf('PRIMARY KEY') !== -1;
        })
        .map(function(f) { return f.field; });
      tabMeta.columns = structure.map(function(f) { return f.field; });
      tabMeta.structure = structure.slice();
      tabMeta.fieldDescriptions = {};
      structure.forEach(function(f) { tabMeta.fieldDescriptions[f.field] = f.description || ''; });
      // 字段拿到了，GUI 构建器要刷新可选列；当前在 GUI 模式则重渲染。
      if (typeof refreshGuiBuilderColumns === 'function') {
        refreshGuiBuilderColumns(tabId);
      }
    }
    
    // 缓存当前页数据，GUI WHERE 值输入框的自动补全候选从这里取
    if (tabMeta) tabMeta.currentPageData = Array.isArray(tableData && tableData.data) ? tableData.data : [];
    
    // 分页查询本身不再带总数（避免大表 COUNT 卡住打开表）。若之前已后台统计过同一条
    // SQL 的精确总数，翻页时直接复用缓存，避免总数闪烁与重复统计。
    const hasCachedCount = tabMeta && tabMeta.countedSql === baseSql && Number.isFinite(tabMeta.countedTotal);
    if (hasCachedCount) {
      tableData.total = tabMeta.countedTotal;
      tableData.total_exact = true;
    }
    
    setResultStatus(tabId, tableData, 'browse');
    updateDataPager(tabId, tableData, 'browse');
    await renderTableData(tableData.data, dataHeaderRow, dataBody, dbType, 'browse');
    
    // 数据已经显示出来了，再另开后台请求去统计精确总行数，拿到后自动刷新底部翻页信息。
    if (!hasCachedCount) {
      startAsyncCount(tabId, connectionId, dbName, baseSql);
    }
  } catch (error) {
    console.error('加载表数据时出错:', error);
    const errText = String(error);
    const summary = errText.length > 160 ? errText.slice(0, 160) + '…' : errText;
    setDataStatus(tabId, '加载失败: ' + summary, 'error');
    updateDataPager(tabId, null, 'query');
    dataBody.innerHTML = buildDataTableStatusRow(
      dataHeaderRow,
      '<strong>加载失败</strong>\n' + escapeHtml(errText),
      { variant: 'error' }
    );
  } finally {
    if (execBtn) execBtn.disabled = false;
  }
}

/**
 * SQL 编辑器两态状态机（workspace ↔ compact）。
 *
 * 设计目的：长 SQL 不再挤掉结果区。
 *   - workspace（专注写）：max-height = 用户拖拽过的工作高度（默认 200px ≈ 10 行）
 *   - compact（让位结果）：贴合内容高度，封顶 ~56px；内容超出则加渐隐遮罩 + "N 行 ↗" 徽章
 *     （短 SQL 收起后不再是固定 56px 空盒子，而是刚好包住内容）
 *
 * 切换规则（全自动，零手动）：
 *   - 初始 / Esc / 编辑器失焦（focus 离开 SQL 编辑器）/ 执行成功后 → compact
 *   - focus / 用户输入（origin !== 'setValue'）/ 点击徽章 → workspace
 *   - 程序写入（GUI builder setValue）不切换态：compact 时按新内容重新贴合高度
 *
 * 持久化：用户拖出来的 workspace 高度写到 localStorage（全局共用一份）。
 */
const SQL_EDITOR_STATE_STORAGE_KEY = 'aigo:sqlEditor:workspaceHeight';
const SQL_EDITOR_DEFAULT_WORKSPACE_HEIGHT = 200;
const SQL_EDITOR_MIN_HEIGHT = 80;

function readPersistedWorkspaceHeight() {
  try {
    const raw = localStorage.getItem(SQL_EDITOR_STATE_STORAGE_KEY);
    const v = raw ? parseInt(raw, 10) : NaN;
    if (Number.isFinite(v) && v >= SQL_EDITOR_MIN_HEIGHT) return v;
  } catch (e) { /* localStorage 不可用时静默走默认 */ }
  return SQL_EDITOR_DEFAULT_WORKSPACE_HEIGHT;
}

function clampWorkspaceHeight(px) {
  const maxByViewport = Math.max(
    SQL_EDITOR_MIN_HEIGHT + 1,
    Math.floor(window.innerHeight * 0.6)
  );
  const hardMax = Math.min(maxByViewport, 500);
  return Math.min(Math.max(px, SQL_EDITOR_MIN_HEIGHT), hardMax);
}

function setupSqlEditorTwoState(tabId, editor, executeBtn) {
  const wrapperEl = editor.getWrapperElement();
  // .sql-input-wrapper → .unified-input-group
  const group = wrapperEl.closest('.unified-input-group');
  if (!group) return;

  // 注入溢出徽章 + resize 手柄（一次性）
  let badge = group.querySelector('.sql-overflow-badge');
  if (!badge) {
    badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'sql-overflow-badge';
    badge.title = '展开 SQL 编辑器';
    badge.innerHTML = '<span class="sql-overflow-badge-count">+0 行</span><span aria-hidden="true">↗</span>';
    group.appendChild(badge);
  }
  let handle = group.querySelector('.sql-resize-handle');
  if (!handle) {
    handle = document.createElement('div');
    handle.className = 'sql-resize-handle';
    handle.title = '拖动调整高度（双击重置）';
    group.appendChild(handle);
  }

  // 初始工作高度：从 localStorage 读，clamp 后写到 group 的 CSS 变量
  const initialHeight = clampWorkspaceHeight(readPersistedWorkspaceHeight());
  group.style.setProperty('--sql-workspace-height', initialHeight + 'px');

  const SQL_EDITOR_COMPACT_HEIGHT = 56;
  let currentState = null;
  let autoCompactTimer = null;

  /** SQL 内容实际占用的高度（含折行），由 CM 的高度树测量，与当前框高无关。
   *  注意不能用 getScrollInfo().height：框比内容高时 scrollHeight 会被夹到框高
   *  （收起瞬间框还停在 workspace 的 200px），会把 1 行 SQL 误判成需要 56px。
   *  heightAtLine(lineCount, 'local') 越界会 clamp 到末行并返回文档底部 = 内容真高
   *  （已含顶部 padding），再补一份底部 padding。 */
  function measureContentHeight() {
    const SQL_EDITOR_LINES_PADDING = 4; // .CodeMirror-lines 底部内边距
    return Math.ceil(
      editor.heightAtLine(editor.lineCount(), 'local') + SQL_EDITOR_LINES_PADDING
    );
  }

  /** compact 态目标高度：贴合内容，但封顶在 compact 上限。 */
  function compactTargetHeight() {
    return Math.min(measureContentHeight(), SQL_EDITOR_COMPACT_HEIGHT);
  }

  function updateOverflowBadge() {
    const hiddenPx = measureContentHeight() - SQL_EDITOR_COMPACT_HEIGHT;
    const overflow = hiddenPx > 1;
    group.classList.toggle('sql-has-overflow', overflow);
    if (overflow) {
      badge.classList.add('is-visible');
      const countEl = badge.querySelector('.sql-overflow-badge-count');
      if (countEl) {
        // 按可视行高换算被折叠掉的行数，折行的长行也能算准
        const lineH = editor.defaultTextHeight() || 18;
        const hiddenRows = Math.max(1, Math.round(hiddenPx / lineH));
        countEl.textContent = '+' + hiddenRows + ' 行';
      }
    } else {
      badge.classList.remove('is-visible');
    }
  }

  function readWorkspaceHeightFromVar() {
    const raw = getComputedStyle(group).getPropertyValue('--sql-workspace-height');
    const v = parseInt(raw, 10);
    return Number.isFinite(v) ? v : SQL_EDITOR_DEFAULT_WORKSPACE_HEIGHT;
  }

  /** 用 editor.setSize 控制高度，让 CM 自己处理 scrollbar 占位 /
   *  最后一行可见性等内部细节（关键：避免 padding-bottom:50px 推走最后一行）。 */
  function applyHeight(px) {
    editor.setSize(null, px);
  }

  function applyState(next) {
    if (next === currentState) return;
    currentState = next;
    group.setAttribute('data-sql-state', next);
    const targetPx = next === 'workspace'
      ? clampWorkspaceHeight(readWorkspaceHeightFromVar())
      : compactTargetHeight();
    applyHeight(targetPx);
    // 切换瞬间触发一次 refresh 让 CM 立刻重新测量 viewport，
    // 等 transition 结束后再 refresh 一次校准滚动位置 / 光标行高
    editor.refresh();
    window.setTimeout(() => { editor.refresh(); }, 240);
  }

  function toWorkspace() {
    if (autoCompactTimer) {
      window.clearTimeout(autoCompactTimer);
      autoCompactTimer = null;
    }
    applyState('workspace');
  }

  function toCompact() {
    if (autoCompactTimer) {
      window.clearTimeout(autoCompactTimer);
      autoCompactTimer = null;
    }
    applyState('compact');
  }

  function toCompactSoon(delay = 300) {
    if (autoCompactTimer) window.clearTimeout(autoCompactTimer);
    autoCompactTimer = window.setTimeout(() => {
      autoCompactTimer = null;
      // 用户在延时内回到编辑器（focus 已切回 group），就不强制收
      if (!group.contains(document.activeElement)) {
        applyState('compact');
      }
    }, delay);
  }

  // ─── 触发钩子 ─────────────────────────────────────────────
  editor.on('focus', toWorkspace);

  // 失焦即收起：焦点离开 SQL 编辑器就贴合内容 compact，不必等执行完
  editor.on('blur', () => {
    // 拖 resize 手柄会让编辑器短暂失焦，拖拽期间别收
    if (document.body.classList.contains('sql-resize-dragging')) return;
    // 延一拍再判：焦点可能只是转到自动补全弹层，hasFocus 仍为 true
    window.setTimeout(() => {
      if (editor.hasFocus()) return;
      if (document.body.classList.contains('sql-resize-dragging')) return;
      toCompact();
    }, 0);
  });

  editor.on('change', (cm, change) => {
    updateOverflowBadge();
    // 区分用户输入 vs 程序 setValue：origin 为 'setValue' 说明是 GUI builder
    // / loadTableData 写进来的，不强制展开，让用户决定何时看
    if (change && change.origin && change.origin !== 'setValue') {
      toWorkspace();
    } else if (currentState === 'compact') {
      // 程序写入且当前收起：按新内容重新贴合 compact 高度
      applyHeight(compactTargetHeight());
      editor.refresh();
    }
  });

  editor.on('keydown', (cm, e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      toCompact();
      // 主动失焦，避免 focus 状态阻止 compact 视觉表现
      try { cm.getInputField().blur(); } catch (err) { /* noop */ }
    }
  });

  // 点击徽章 / compact 态点击编辑器任意位置 → 展开 + 把光标定位
  badge.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toWorkspace();
    editor.focus();
  });

  // 执行按钮的成功 / 失败分支由 initTabSqlQuery 内的 click handler 直接调
  // ownerTab.sqlEditorState.toCompact() / toWorkspace()，这里不挂全局 click 监听，
  // 避免 invoke 慢于定时器导致的 race。

  // ─── resize 手柄拖拽 + 持久化 ─────────────────────────────
  let dragState = null;
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = parseInt(
      getComputedStyle(group).getPropertyValue('--sql-workspace-height'),
      10
    ) || initialHeight;
    dragState = { startY, startH };
    handle.classList.add('is-dragging');
    document.body.classList.add('sql-resize-dragging');

    const onMove = (ev) => {
      if (!dragState) return;
      const delta = ev.clientY - dragState.startY;
      const next = clampWorkspaceHeight(dragState.startH + delta);
      group.style.setProperty('--sql-workspace-height', next + 'px');
      // 只在 workspace 态实时同步到编辑器；compact 态拖拽只更新偏好值，
      // 下次切回 workspace 时由 applyState 读 CSS var 应用
      if (currentState === 'workspace') {
        applyHeight(next);
      }
    };
    const onUp = () => {
      const finalH = parseInt(
        getComputedStyle(group).getPropertyValue('--sql-workspace-height'),
        10
      );
      if (Number.isFinite(finalH)) {
        try { localStorage.setItem(SQL_EDITOR_STATE_STORAGE_KEY, String(finalH)); }
        catch (err) { /* localStorage 满 / 隐私模式：静默 */ }
      }
      dragState = null;
      handle.classList.remove('is-dragging');
      document.body.classList.remove('sql-resize-dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  handle.addEventListener('dblclick', () => {
    const def = SQL_EDITOR_DEFAULT_WORKSPACE_HEIGHT;
    group.style.setProperty('--sql-workspace-height', def + 'px');
    try { localStorage.setItem(SQL_EDITOR_STATE_STORAGE_KEY, String(def)); }
    catch (err) { /* noop */ }
    if (currentState === 'workspace') applyHeight(def);
  });

  // ─── 初始态决定 ───────────────────────────────────────────
  // 让 CM 先把 textarea 的初值同步进来再判定
  window.setTimeout(() => {
    updateOverflowBadge();
    const hasContent = editor.getValue().trim().length > 0;
    applyState(hasContent ? 'compact' : 'workspace');
  }, 0);

  // 暴露给 tab 对象，供 execute click handler 在成功 / 失败分支显式切换
  const ownerTab = tabs.find(t => t.id === tabId);
  if (ownerTab) {
    ownerTab.sqlEditorState = {
      toWorkspace,
      toCompact,
      toCompactSoon
    };
  }
}

function initTabSqlQuery(tabId, queryType = 'mysql') {
  const executeBtn = document.getElementById(tabId + '_executeSqlBtn');
  const historyBtn = document.getElementById(tabId + '_historySqlBtn');
  const sqlInput = document.getElementById(tabId + '_sqlQueryInput');
  
  if (!executeBtn || !historyBtn || !sqlInput) return;
  
  const editor = CodeMirror.fromTextArea(sqlInput, {
    mode: queryType === 'redis' ? 'text/plain' : 'text/x-sql',
    theme: 'material',
    lineNumbers: false,
    lineWrapping: true,
    indentUnit: 2,
    autoCloseBrackets: true,
    matchBrackets: true,
    showHint: queryType !== 'redis',
    // viewportMargin 用默认值（10），长 SQL 走虚拟化，不再一次性渲染所有行。
    // scrollbarStyle 用默认 native，配合外层 .unified-input-group 的 max-height，
    // 让长 SQL 在 wrapper 内部纵向滚动。
    gutters: [],
    hintOptions: {
      completeSingle: false,
      closeOnUnfocus: true,
      container: document.body,
      tables: {},
      defaultTable: '',
      disableKeywords: false
    },
    extraKeys: {
      'Ctrl-N': 'autocomplete',
      'Tab': function(cm) {
        if (cm.somethingSelected()) {
          cm.indentSelection('add');
        } else {
          cm.replaceSelection('  ', 'end');
        }
      },
      'Ctrl-Enter': function(cm) {
        executeBtn.click();
      }
    }
  });
  
  // 不在这里 setSize——setupSqlEditorTwoState 在 init 末尾会按状态调
  // editor.setSize(null, targetPx)，由它统一控制高度（含两态切换、resize 拖拽）。
  
  // 把 editor 实例绑到对应 tab，便于 GUI 构建器 / loadTableData 等定位到本 tab 的编辑器
  const ownerTab = tabs.find(t => t.id === tabId);
  if (ownerTab) ownerTab.editor = editor;
  
  function syncTabEditorTheme() {
    const theme = document.body.getAttribute('data-theme') || 'light';
    editor.setOption('theme', theme === 'dark' ? 'dracula' : 'material');
    editor.refresh();
  }
  syncTabEditorTheme();
  document.addEventListener('aigo-themechange', syncTabEditorTheme);
  
  editor.setOption('hintOptions', {
    hint: function(cm) {
      const cur = cm.getCursor();
      const token = cm.getTokenAt(cur);
      const start = token.start;
      const end = cur.ch;
      const line = cm.getLine(cur.line);
      const word = token.string;
      
      const sqlKeywords = [
        'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'LIKE', 'BETWEEN',
        'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE',
        'DROP', 'ALTER', 'ADD', 'COLUMN', 'INDEX', 'PRIMARY', 'KEY', 'FOREIGN',
        'REFERENCES', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'OUTER', 'ON', 'AS',
        'ORDER', 'BY', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'DISTINCT', 'COUNT',
        'SUM', 'AVG', 'MAX', 'MIN', 'UNION', 'ALL', 'EXISTS', 'CASE', 'WHEN',
        'THEN', 'ELSE', 'END', 'NULL', 'IS', 'ASC', 'DESC', 'USE', 'DATABASE',
        'SHOW', 'TABLES', 'DESCRIBE', 'DESC', 'TRUNCATE', 'RENAME', 'GRANT',
        'REVOKE', 'COMMIT', 'ROLLBACK', 'TRANSACTION', 'BEGIN', 'START'
      ];
      
      const sqlFunctions = [
        'COUNT', 'SUM', 'AVG', 'MAX', 'MIN', 'CONCAT', 'SUBSTRING', 'LENGTH',
        'UPPER', 'LOWER', 'TRIM', 'LTRIM', 'RTRIM', 'REPLACE', 'REVERSE',
        'DATE', 'NOW', 'CURDATE', 'CURTIME', 'YEAR', 'MONTH', 'DAY', 'HOUR',
        'MINUTE', 'SECOND', 'DATEDIFF', 'DATE_ADD', 'DATE_SUB', 'COALESCE',
        'IFNULL', 'NULLIF', 'CAST', 'CONVERT', 'ABS', 'CEIL', 'FLOOR', 'ROUND',
        'RAND', 'POW', 'SQRT', 'MOD', 'IF', 'CASE', 'GROUP_CONCAT'
      ];
      
      const activeTab = tabs.find(t => t.id === tabId);
      let tableNames = [];
      let fieldNames = [];
      
      if (activeTab) {
        const connection = getConnectionById(activeTab.connectionId);
        if (connection && connection.databases) {
          const db = connection.databases.find(d => d.name === activeTab.dbName);
          if (db && db.tables) {
            tableNames = db.tables;
          }
        }
        
        const dataHeaderRow = document.getElementById(tabId + '_dataHeaderRow');
        if (dataHeaderRow) {
          fieldNames = Array.from(dataHeaderRow.querySelectorAll('th'))
            .map(th => th.textContent.trim())
            .filter(t => t !== '-');
        }
      }
      
      let suggestions = [];
      
      if (word.length > 0) {
        sqlKeywords.forEach(keyword => {
          if (keyword.toLowerCase().startsWith(word.toLowerCase())) {
            suggestions.push({
              text: keyword,
              displayText: keyword,
              className: 'cm-keyword'
            });
          }
        });
        
        sqlFunctions.forEach(func => {
          if (func.toLowerCase().startsWith(word.toLowerCase())) {
            suggestions.push({
              text: func + '()',
              displayText: func + '()',
              className: 'cm-function'
            });
          }
        });
        
        tableNames.forEach(table => {
          if (table.toLowerCase().startsWith(word.toLowerCase())) {
            suggestions.push({
              text: table,
              displayText: table,
              className: 'cm-variable'
            });
          }
        });
        
        fieldNames.forEach(field => {
          if (field.toLowerCase().startsWith(word.toLowerCase())) {
            suggestions.push({
              text: field,
              displayText: field,
              className: 'cm-property'
            });
          }
        });
      } else {
        suggestions = sqlKeywords.slice(0, 10).map(keyword => ({
          text: keyword,
          displayText: keyword,
          className: 'cm-keyword'
        }));
      }
      
      if (suggestions.length > 0) {
        return {
          list: suggestions,
          from: CodeMirror.Pos(cur.line, start),
          to: CodeMirror.Pos(cur.line, end)
        };
      }
    }
  });
  
  setupSqlEditorTwoState(tabId, editor, executeBtn);
  
  function getHistoryKey() {
    const activeTab = tabs.find(t => t.id === tabId);
    if (!activeTab) return 'sqlHistory';
    const connection = getConnectionById(activeTab.connectionId);
    const connectionName = connection ? connection.name : activeTab.connectionId;
    return `${connectionName}_${activeTab.dbName}_${activeTab.tableName}`;
  }
  
  function getHistory() {
    const key = getHistoryKey();
    return JSON.parse(localStorage.getItem(key) || '[]');
  }
  
  function saveHistory(history) {
    const key = getHistoryKey();
    localStorage.setItem(key, JSON.stringify(history));
  }
  
  async function loadFavoritesFromFile() {
    try {
      const { invoke } = getTauriApi();
      const key = getHistoryKey();
      const items = await invoke('load_pinned_history', { tableKey: key });
      return items.map(h => {
        if (h.pinned !== undefined && h.favorited === undefined) h.favorited = h.pinned;
        return h;
      });
    } catch (error) {
      console.error('加载收藏历史失败:', error);
      return [];
    }
  }

  async function saveFavoritesToFile(history) {
    try {
      const { invoke } = getTauriApi();
      const key = getHistoryKey();
      const favItems = history.filter(h => h.favorited);
      if (favItems.length > 0) {
        await invoke('save_pinned_history', { tableKey: key, history: favItems });
      } else {
        await invoke('delete_pinned_history', { tableKey: key });
      }
    } catch (error) {
      console.error('保存收藏历史失败:', error);
    }
  }

  function migrateItem(h) {
    if (h.pinned !== undefined && h.favorited === undefined) {
      h.favorited = h.pinned;
      delete h.pinned;
    }
    if (h.note === undefined) h.note = '';
    if (h.favorited === undefined) h.favorited = false;
    return h;
  }

  async function initHistory() {
    const favsFromFile = await loadFavoritesFromFile();
    let localHistory = getHistory().map(migrateItem);

    const favMap = new Map(favsFromFile.map(h => [h.sql, migrateItem(h)]));
    localHistory = localHistory.map(h => favMap.has(h.sql) ? { ...h, ...favMap.get(h.sql) } : h);
    for (const fav of favsFromFile) {
      if (!localHistory.find(h => h.sql === fav.sql)) localHistory.unshift(migrateItem(fav));
    }
    saveHistory(localHistory);
    return localHistory;
  }

  function addToHistory(sql) {
    let history = getHistory().map(migrateItem);
    const existingIndex = history.findIndex(h => h.sql === sql);
    if (existingIndex !== -1) {
      history[existingIndex].timestamp = Date.now();
    } else {
      history.unshift({ sql, timestamp: Date.now(), favorited: false, note: '' });
    }
    const favs = history.filter(h => h.favorited);
    const rest = history.filter(h => !h.favorited).slice(0, 50);
    history = [...favs, ...rest];
    saveHistory(history);
  }
  
  let _executing = false;
  executeBtn.addEventListener('click', async function() {
    if (_executing) return;
    
    const activeTab = tabs.find(t => t.id === tabId);
    if (!activeTab) return;
    
    // 只看 SQL 编辑器里的文本，不再分 GUI / SQL 模式
    const sql = editor.getValue().trim();
    if (!sql) {
      alert(queryType === 'redis' ? '请输入 Redis 命令' : '请输入 SQL 查询语句');
      return;
    }
    
    if (typeof QueryDestructiveConfirm !== 'undefined') {
      const destructiveBackend = queryType === 'redis' ? 'redis' : 'sql';
      if (QueryDestructiveConfirm.needsConfirm(destructiveBackend, sql)) {
        if (!confirm(QueryDestructiveConfirm.getMessage(destructiveBackend))) {
          return;
        }
      }
    }
    
    _executing = true;
    executeBtn.disabled = true;
    const origHTML = executeBtn.innerHTML;
    executeBtn.innerHTML = '<span class="db-spinner db-spinner--sm"></span> 执行中…';
    
    const dataHeaderRow = document.getElementById(tabId + '_dataHeaderRow');
    const dataBody = document.getElementById(tabId + '_dataBody');
    if (dataBody) {
      dataBody.innerHTML = buildDataTableStatusRow(
        dataHeaderRow,
        '<div class="table-loading-overlay"><span class="db-spinner"></span> 执行查询中…</div>',
        { variant: 'muted' }
      );
    }
    setDataStatus(tabId, '执行查询中...', 'loading');
    
    try {
      const { invoke } = getTauriApi();
      // SELECT / WITH（非 redis）走分页通道：让翻页和"当前 SQL"联动，
      // 同时拿到 total 让 pager 显示正确总页数。
      // SHOW / DESC / DESCRIBE / EXPLAIN 也返回结果集但不能作为子查询，
      // 走 execute_sql_query 直接执行。
      const usePaged = queryType !== 'redis' && sqlIsPageable(sql);
      let result;
      let source;
      if (usePaged) {
        const pageSize = activeTab.pageSize || 100;
        activeTab.baseSql = sql;
        activeTab.page = 1;
        result = await invoke('execute_sql_paged', {
          connectionId: activeTab.connectionId,
          dbName: activeTab.dbName,
          sql: sql,
          limit: pageSize,
          offset: 0,
        });
        source = 'browse';
      } else {
        result = await invoke('execute_sql_query', {
          connectionId: activeTab.connectionId,
          dbName: activeTab.dbName,
          sql: sql,
        });
        source = 'query';
      }
      
      activeTab.lastExecutedSql = sql;
      activeTab.currentPageData = Array.isArray(result && result.data) ? result.data : [];
      setResultStatus(tabId, result, source);
      updateDataPager(tabId, result, source);
      await renderTableData(result.data, dataHeaderRow, dataBody, queryType, source);
      
      // 可翻页查询的总行数交给后台统计，避免大表 COUNT 阻塞执行结果的展示。
      if (usePaged) {
        startAsyncCount(tabId, activeTab.connectionId, activeTab.dbName, sql);
      }
      
      addToHistory(sql);
      
      // 执行成功：300ms 后让 SQL 编辑器收起，把空间让给结果区
      activeTab.sqlEditorState?.toCompactSoon(300);
      
    } catch (error) {
      console.error('查询失败:', error);
      const errText = String(error);
      // 状态栏只放一行简报（textContent 限长，避免超长 MySQL 错误把 footer 撑炸），
      // 完整内容塞进表格中央那行，并通过 title 在 hover 时显示。
      const summary = errText.length > 160 ? errText.slice(0, 160) + '…' : errText;
      setDataStatus(tabId, '查询失败: ' + summary, 'error');
      updateDataPager(tabId, null, 'query');
      if (dataBody) {
        dataBody.innerHTML = buildDataTableStatusRow(
          dataHeaderRow,
          '<strong>查询失败</strong>\n' + escapeHtml(errText),
          { variant: 'error' }
        );
      }
      // 执行失败：保持 / 切回 workspace，让用户能看到完整 SQL 方便改
      activeTab.sqlEditorState?.toWorkspace();
    } finally {
      _executing = false;
      executeBtn.disabled = false;
      executeBtn.innerHTML = origHTML;
    }
  });
  
  historyBtn.addEventListener('click', async function() {
    let history = await initHistory();

    if (history.length === 0) {
      alert('暂无历史记录');
      return;
    }

    const activeTab = tabs.find(t => t.id === tabId);
    const title = queryType === 'redis' ? 'Redis 命令' : 'SQL 历史';
    const favIcon = `<svg width="12" height="12" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z"></path></svg>`;
    const noteIcon = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
    const searchIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
    const closeIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;

    let currentTab = 'all';
    let searchQuery = '';
    let hoverTimer = null;

    function timeAgo(ts) {
      if (!ts) return '';
      const d = Date.now() - ts, s = Math.floor(d/1000), m = Math.floor(s/60), h = Math.floor(m/60);
      if (h > 24) return new Date(ts).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      if (h > 0) return h + ' 小时前';
      if (m > 0) return m + ' 分钟前';
      return '刚刚';
    }

    function filteredItems() {
      let items = history.map((h, i) => ({ ...h, _idx: i }));
      if (currentTab === 'fav') items = items.filter(h => h.favorited);
      else if (currentTab === 'history') items = items.filter(h => !h.favorited);
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        items = items.filter(h => h.sql.toLowerCase().includes(q) || (h.note && h.note.toLowerCase().includes(q)));
      }
      return items;
    }

    function renderList() {
      const list = modal.querySelector('.sql-history-list');
      const items = filteredItems();
      const favCount = history.filter(h => h.favorited).length;
      const histCount = history.filter(h => !h.favorited).length;
      modal.querySelector('[data-tab="fav"] .tab-count').textContent = '(' + favCount + ')';
      modal.querySelector('[data-tab="history"] .tab-count').textContent = '(' + histCount + ')';
      modal.querySelector('[data-tab="all"] .tab-count').textContent = '(' + history.length + ')';

      if (items.length === 0) {
        list.innerHTML = '<div class="sql-history-empty">' + (searchQuery ? '没有匹配的记录' : '暂无记录') + '</div>';
        return;
      }
      list.innerHTML = items.map(item => `
        <div class="sql-history-item ${item.favorited ? 'favorited' : ''}" data-idx="${item._idx}">
          <div class="sql-history-body">
            ${item.note ? '<div class="sql-history-note">' + noteIcon + ' ' + escapeHtml(item.note) + '</div>' : ''}
            <div class="sql-history-text">${escapeHtml(item.sql)}</div>
            <div class="sql-history-time">${timeAgo(item.timestamp)}</div>
          </div>
          <div class="sql-history-actions">
            <button class="btn-icon note-history" data-idx="${item._idx}" title="备注">
              ${noteIcon}
            </button>
            <button class="btn-icon fav-history ${item.favorited ? 'active' : ''}" data-idx="${item._idx}" title="${item.favorited ? '取消收藏' : '收藏'}">
              ${item.favorited ? favIcon.replace('fill="none"', '').replace('<path', '<path fill="currentColor"') : favIcon.replace(/fill="[^"]*"/, 'fill="none"')}
            </button>
            <button class="btn-icon delete-history" data-idx="${item._idx}" title="删除">
              ${closeIcon}
            </button>
          </div>
        </div>
      `).join('');
      bindListEvents();
    }

    function bindListEvents() {
      modal.querySelectorAll('.sql-history-item').forEach(el => {
        el.addEventListener('click', function(e) {
          if (e.target.closest('.fav-history') || e.target.closest('.delete-history') || e.target.closest('.note-history')) return;
          const idx = parseInt(this.dataset.idx);
          editor.setValue(history[idx].sql);
          closeModal();
          editor.focus();
        });

        el.addEventListener('mouseenter', function() {
          const self = this;
          hoverTimer = setTimeout(() => { self.classList.add('expanded'); }, 800);
        });
        el.addEventListener('mouseleave', function() {
          clearTimeout(hoverTimer);
          this.classList.remove('expanded');
        });
      });

      modal.querySelectorAll('.fav-history').forEach(btn => {
        btn.addEventListener('click', async function(e) {
          e.stopPropagation();
          const idx = parseInt(this.dataset.idx);
          history[idx].favorited = !history[idx].favorited;
          saveHistory(history);
          await saveFavoritesToFile(history);
          renderList();
        });
      });

      modal.querySelectorAll('.delete-history').forEach(btn => {
        btn.addEventListener('click', async function(e) {
          e.stopPropagation();
          const idx = parseInt(this.dataset.idx);
          history.splice(idx, 1);
          saveHistory(history);
          await saveFavoritesToFile(history);
          if (history.length === 0) { closeModal(); return; }
          renderList();
        });
      });

      modal.querySelectorAll('.note-history').forEach(btn => {
        btn.addEventListener('click', function(e) {
          e.stopPropagation();
          const idx = parseInt(this.dataset.idx);
          showNoteEditor(idx);
        });
      });
    }

    function showNoteEditor(idx) {
      let existing = modal.querySelector('.note-edit-row');
      if (existing) existing.remove();
      const item = modal.querySelector(`.sql-history-item[data-idx="${idx}"]`);
      if (!item) return;
      const row = document.createElement('div');
      row.className = 'note-edit-row';
      row.innerHTML = `<input type="text" value="${escapeHtml(history[idx].note || '')}" placeholder="输入备注，描述这条 SQL 的作用…" maxlength="100">
        <button class="note-edit-save">保存</button>
        <button class="note-edit-cancel">取消</button>`;
      item.after(row);
      const input = row.querySelector('input');
      input.focus();
      input.select();
      row.querySelector('.note-edit-save').addEventListener('click', async function() {
        history[idx].note = input.value.trim();
        saveHistory(history);
        if (history[idx].favorited) await saveFavoritesToFile(history);
        row.remove();
        renderList();
      });
      row.querySelector('.note-edit-cancel').addEventListener('click', function() { row.remove(); });
      input.addEventListener('keydown', function(ev) {
        if (ev.key === 'Enter') row.querySelector('.note-edit-save').click();
        if (ev.key === 'Escape') row.remove();
      });
    }

    function closeModal() {
      clearTimeout(hoverTimer);
      if (modal.parentNode) modal.parentNode.removeChild(modal);
    }

    const modal = document.createElement('div');
    modal.className = 'sql-history-modal';
    const favCount = history.filter(h => h.favorited).length;
    const histCount = history.filter(h => !h.favorited).length;
    modal.innerHTML = `
      <div class="sql-history-content">
        <div class="sql-history-header">
          <h3>${title}</h3>
          <span class="history-context">${activeTab?.tableName || ''}</span>
          <button class="btn-icon close-history">${closeIcon}</button>
        </div>
        <div class="sql-history-search">
          <span class="sql-history-search-icon">${searchIcon}</span>
          <input type="text" placeholder="搜索 SQL 或备注…">
        </div>
        <div class="sql-history-tabs">
          <button class="sql-history-tab active" data-tab="all">全部<span class="tab-count">(${history.length})</span></button>
          <button class="sql-history-tab" data-tab="fav">收藏<span class="tab-count">(${favCount})</span></button>
          <button class="sql-history-tab" data-tab="history">历史<span class="tab-count">(${histCount})</span></button>
        </div>
        <div class="sql-history-list"></div>
      </div>
    `;
    document.body.appendChild(modal);
    renderList();

    modal.querySelector('.close-history').addEventListener('click', closeModal);
    modal.addEventListener('click', function(e) { if (e.target === modal) closeModal(); });
    document.addEventListener('keydown', function onEsc(e) {
      if (e.key === 'Escape') { closeModal(); document.removeEventListener('keydown', onEsc); }
    });

    modal.querySelectorAll('.sql-history-tab').forEach(tab => {
      tab.addEventListener('click', function() {
        modal.querySelectorAll('.sql-history-tab').forEach(t => t.classList.remove('active'));
        this.classList.add('active');
        currentTab = this.dataset.tab;
        renderList();
      });
    });

    const searchInput = modal.querySelector('.sql-history-search input');
    searchInput.addEventListener('input', function() {
      searchQuery = this.value.trim();
      renderList();
    });
    setTimeout(() => searchInput.focus(), 50);
  });

  const fieldsBtn = document.getElementById(tabId + '_fieldsBtn');
  if (fieldsBtn) {
    fieldsBtn.addEventListener('click', async function() {
      const activeTab = tabs.find(t => t.id === tabId);
      if (!activeTab) return;
      
      const dataHeaderRow = document.getElementById(tabId + '_dataHeaderRow');
      const fromDom = Array.from(dataHeaderRow.querySelectorAll('th'))
        .map(function(th) { return getDataThColumnName(th); })
        .filter(function(t) { return t && t !== '-'; });
      const currentColumns =
        activeTab.lastResultColumns && activeTab.lastResultColumns.length > 0
          ? activeTab.lastResultColumns
          : fromDom;

      await showFieldsModal(tabId, activeTab, currentColumns, queryType);
    });
  }
}

function renderTableStructure(structure, container) {
  container.innerHTML = '';
  structure.forEach(field => {
    const row = document.createElement('tr');
    row.innerHTML = `
      <td>${field.field}</td>
      <td>${field.type}</td>
      <td>${field.length}</td>
      <td>${field.constraints}</td>
      <td>${field.default}</td>
      <td>${field.description}</td>
    `;
    container.appendChild(row);
  });
}

function getFieldsConfigKey(activeTab) {
  const connection = getConnectionById(activeTab.connectionId);
  const connectionName = connection ? connection.name : activeTab.connectionId;
  return `${connectionName}_${activeTab.dbName}_${activeTab.tableName}`;
}

/**
 * 没有用户自定义排序时的默认列顺序：
 * 主键 / id 放前面，创建/更新/删除时间等审计列放最后，其余保持数据库物理列顺序（ordinal_position）。
 */
function buildDefaultFieldOrder(columns, tab) {
  const list = Array.from(columns || []);
  const pk = new Set((tab && tab.primaryKeyColumns) || []);
  const head = [];
  const tail = [];
  const body = [];
  const auditRe = /(^|_)(created?|updated?|modified?|deleted?)(_?(at|time|date|on))?$/i;

  list.forEach(function(col) {
    const name = String(col);
    if (pk.has(name) || /^id$/i.test(name)) {
      head.push(name);
    } else if (auditRe.test(name)) {
      tail.push(name);
    } else {
      body.push(name);
    }
  });
  return head.concat(body, tail);
}

/**
 * 将已保存的字段显示配置与当前结果集（或表）的列名对齐：新增列默认显示，已删除列从配置中剔除，
 * 用户曾隐藏的列在仍存在时保持隐藏。
 */
function mergeSavedFieldsWithCurrentColumns(savedConfig, currentColumns, preferredOrder) {
  if (!currentColumns || currentColumns.length === 0) {
    return { visibleFields: [], fieldOrder: [], allFields: [] };
  }
  const savedVisible = savedConfig.visibleFields || [];
  const savedOrder = (savedConfig.fieldOrder && savedConfig.fieldOrder.length)
    ? savedConfig.fieldOrder
    : (preferredOrder || []);
  const savedAll = savedConfig.allFields || [];
  const cw = savedConfig.columnWidths && typeof savedConfig.columnWidths === 'object' && !Array.isArray(savedConfig.columnWidths)
    ? savedConfig.columnWidths
    : {};

  const knownSet = new Set();
  [savedOrder, savedAll, savedVisible, Object.keys(cw)].forEach(function(arr) {
    (arr || []).forEach(function(c) {
      if (c) knownSet.add(c);
    });
  });

  const visibleFields = [];
  for (let i = 0; i < currentColumns.length; i++) {
    const col = currentColumns[i];
    if (!knownSet.has(col)) {
      visibleFields.push(col);
    } else if (savedVisible.includes(col)) {
      visibleFields.push(col);
    }
  }

  const fieldOrder = [];
  const seen = new Set();
  for (let i = 0; i < savedOrder.length; i++) {
    const col = savedOrder[i];
    if (currentColumns.includes(col) && !seen.has(col)) {
      fieldOrder.push(col);
      seen.add(col);
    }
  }
  for (let i = 0; i < currentColumns.length; i++) {
    const col = currentColumns[i];
    if (!seen.has(col)) {
      fieldOrder.push(col);
      seen.add(col);
    }
  }

  return {
    visibleFields: visibleFields,
    fieldOrder: fieldOrder,
    allFields: fieldOrder.slice()
  };
}

async function loadFieldsConfig(activeTab, currentColumns) {
  const key = getFieldsConfigKey(activeTab);
  let savedConfig = {};
  
  try {
    const { invoke } = getTauriApi();
    savedConfig = await invoke('load_fields_config', { configKey: key });
  } catch (error) {
    console.error('加载字段配置失败:', error);
    savedConfig = JSON.parse(localStorage.getItem(`fields_config_${key}`) || '{}');
  }
  
  const rawCw = savedConfig.columnWidths;
  const columnWidths =
    rawCw && typeof rawCw === 'object' && !Array.isArray(rawCw) ? rawCw : {};

  const hasSavedOrder = Array.isArray(savedConfig.fieldOrder) && savedConfig.fieldOrder.length > 0;
  const preferredOrder = hasSavedOrder ? [] : buildDefaultFieldOrder(currentColumns, activeTab);
  const merged = mergeSavedFieldsWithCurrentColumns(savedConfig, currentColumns, preferredOrder);

  const prunedWidths = {};
  Object.keys(columnWidths).forEach(function(k) {
    if (merged.allFields.includes(k)) {
      prunedWidths[k] = columnWidths[k];
    }
  });

  return {
    visibleFields: merged.visibleFields,
    fieldOrder: merged.fieldOrder,
    allFields: merged.allFields,
    columnWidths: prunedWidths
  };
}

/** 默认列宽启发式；savedMap 为字段名 -> 像素（来自 fields_*.json 的 columnWidths） */
function getColumnWidthPx(col, savedMap) {
  const map = savedMap || {};
  const w = map[col];
  if (typeof w === 'number' && w >= 50 && w <= 2000) {
    return Math.round(w);
  }
  const textLength = String(col).length;
  const calculatedWidth = Math.max(textLength * 8 + 32, 120);
  return Math.min(calculatedWidth, 300);
}

function getDataThColumnName(th) {
  if (!th || th.tagName !== 'TH') return '';
  const clone = th.cloneNode(true);
  const h = clone.querySelector('.resize-handle');
  if (h) h.remove();
  return clone.textContent.trim();
}

/** 数据表列宽拖拽结束后写入与字段顺序相同的 JSON（fields_*.json） */
async function persistColumnWidthsFromTable(tableEl) {
  if (!tableEl || !tableEl.id) return;
  const tabId = tableEl.id.replace(/_dataTable$/, '');
  if (!tabId) return;
  const activeTab = tabs.find(t => t.id === tabId);
  if (!activeTab || activeTab.queryType === 'redis') return;

  const headerRow = tableEl.querySelector('thead tr');
  if (!headerRow) return;
  const thList = headerRow.querySelectorAll('th');
  const columnNames = [];
  const columnWidths = {};
  thList.forEach((th) => {
    const name = getDataThColumnName(th);
    if (!name || name === '-') return;
    columnNames.push(name);
    const w = Math.max(50, Math.round(th.offsetWidth));
    columnWidths[name] = w;
  });
  if (columnNames.length === 0) return;

  try {
    const config = await loadFieldsConfig(activeTab, columnNames);
    const merged = { ...(config.columnWidths || {}) };
    columnNames.forEach(n => {
      if (Object.prototype.hasOwnProperty.call(columnWidths, n)) {
        merged[n] = columnWidths[n];
      }
    });
    Object.keys(merged).forEach(k => {
      if (!columnNames.includes(k)) delete merged[k];
    });
    await saveFieldsConfig(activeTab, {
      ...config,
      columnWidths: merged
    });
  } catch (e) {
    console.error('保存列宽失败:', e);
  }
}

async function saveFieldsConfig(activeTab, config) {
  const key = getFieldsConfigKey(activeTab);
  
  try {
    const { invoke } = getTauriApi();
    await invoke('save_fields_config', { configKey: key, config: config });
  } catch (error) {
    console.error('保存字段配置失败:', error);
    localStorage.setItem(`fields_config_${key}`, JSON.stringify(config));
  }
}

async function showFieldsModal(tabId, activeTab, currentColumns, queryType) {
  if (queryType === 'redis') {
    alert('Redis 控制台暂不支持字段编辑功能');
    return;
  }
  
  const config = await loadFieldsConfig(activeTab, currentColumns);
  
  const modal = document.createElement('div');
  modal.className = 'fields-modal';
  modal.innerHTML = `
    <div class="fields-content">
      <div class="fields-header">
        <h3>字段显示设置</h3>
        <span class="fields-context">${activeTab.tableName}</span>
        <button class="btn-icon close-fields">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
      <div class="fields-body">
        <div class="fields-description">
          <p>拖拽字段可以调整显示顺序，勾选/取消勾选可以控制字段的显示与隐藏</p>
        </div>
        <div class="fields-list" id="fieldsList">
          ${config.allFields.map(field => `
            <div class="field-item" data-field="${field}" draggable="true">
              <label class="field-checkbox">
                <input type="checkbox" ${config.visibleFields.includes(field) ? 'checked' : ''}>
                <span class="checkmark"></span>
              </label>
              <span class="field-name">${escapeHtml(field)}</span>
              <div class="field-actions">
                <button class="btn-icon move-up" title="上移">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="18 15 12 9 6 15"></polyline>
                  </svg>
                </button>
                <button class="btn-icon move-down" title="下移">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="6 9 12 15 18 9"></polyline>
                  </svg>
                </button>
                <button class="btn-icon delete-sort" title="删除排序">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>
                </button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
      <div class="fields-footer">
        <button class="btn btn-secondary" id="resetFields">重置</button>
        <button class="btn btn-primary" id="applyFields">应用</button>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);
  
  initFieldsModalEvents(modal, tabId, activeTab, config);
}

function initFieldsModalEvents(modal, tabId, activeTab, config) {
  const closeBtn = modal.querySelector('.close-fields');
  const applyBtn = modal.querySelector('#applyFields');
  const resetBtn = modal.querySelector('#resetFields');
  const fieldsList = modal.querySelector('#fieldsList');
  
  closeBtn.addEventListener('click', function() {
    document.body.removeChild(modal);
  });
  
  modal.addEventListener('click', function(e) {
    if (e.target === modal) {
      document.body.removeChild(modal);
    }
  });
  
  applyBtn.addEventListener('click', async function() {
    const newConfig = getCurrentFieldsConfig(fieldsList, config);
    await saveFieldsConfig(activeTab, newConfig);
    applyFieldsConfig(tabId, newConfig);
    document.body.removeChild(modal);
  });
  
  resetBtn.addEventListener('click', async function() {
    const dataHeaderRow = document.getElementById(tabId + '_dataHeaderRow');
    const fromDom = Array.from(dataHeaderRow.querySelectorAll('th'))
      .map(function(th) { return getDataThColumnName(th); })
      .filter(function(t) { return t && t !== '-'; });
    const currentColumns =
      activeTab.lastResultColumns && activeTab.lastResultColumns.length > 0
        ? activeTab.lastResultColumns
        : fromDom;

    const resetConfig = {
      visibleFields: currentColumns,
      fieldOrder: currentColumns,
      allFields: currentColumns,
      columnWidths: {}
    };
    
    await saveFieldsConfig(activeTab, resetConfig);
    applyFieldsConfig(tabId, resetConfig);
    document.body.removeChild(modal);
  });
  
  initDragAndDrop(fieldsList, modal);
  initFieldActions(fieldsList);
  
  console.log('字段编辑弹窗初始化完成，字段数量:', fieldsList.querySelectorAll('.field-item').length);
}

function getCurrentFieldsConfig(fieldsList, persistedConfig) {
  const allFields = persistedConfig.allFields;
  const fieldItems = Array.from(fieldsList.querySelectorAll('.field-item'));
  const visibleFields = [];
  const fieldOrder = [];
  
  fieldItems.forEach(item => {
    const field = item.getAttribute('data-field');
    const isVisible = item.querySelector('input[type="checkbox"]').checked;
    
    fieldOrder.push(field);
    if (isVisible) {
      visibleFields.push(field);
    }
  });
  
  return {
    visibleFields,
    fieldOrder,
    allFields,
    columnWidths: persistedConfig.columnWidths || {}
  };
}

function applyFieldsConfig(tabId, config) {
  const activeTab = tabs.find(t => t.id === tabId);
  if (!activeTab) return;
  
  const dataHeaderRow = document.getElementById(tabId + '_dataHeaderRow');
  const dataBody = document.getElementById(tabId + '_dataBody');
  
  if (dataHeaderRow && dataBody) {
    const dataTable = document.getElementById(tabId + '_dataTable');
    if (dataTable) {
      const currentData = getCurrentTableData(dataBody);
      if (currentData.length > 0) {
        const filteredData = currentData.map(row => {
          const filteredRow = {};
          config.visibleFields.forEach(field => {
            if (field in row) {
              filteredRow[field] = row[field];
            }
          });
          return filteredRow;
        });
        
        const orderedColumns = config.fieldOrder.filter(field => config.visibleFields.includes(field));
        renderTableDataWithOrder(filteredData, dataHeaderRow, dataBody, orderedColumns, null, config.columnWidths || {});
      }
    }
  }
}

function getCurrentTableData(dataBody) {
  const data = [];
  const rows = dataBody.querySelectorAll('tr');
  
  if (rows.length === 0) return data;
  
  const headerRow = dataBody.parentElement.querySelector('thead tr');
  const headers = Array.from(headerRow.querySelectorAll('th')).map(th => th.textContent.trim());
  
  rows.forEach(row => {
    const cells = row.querySelectorAll('td');
    if (cells.length === headers.length) {
      const rowData = {};
      headers.forEach((header, index) => {
        rowData[header] = cells[index].textContent;
      });
      data.push(rowData);
    }
  });
  
  return data;
}

function renderTableDataWithOrder(data, headerRow, container, orderedColumns, _dataSource, columnWidthsMap) {
  if (data.length === 0) {
    headerRow.innerHTML = '<th>-</th>';
    container.innerHTML = '<tr><td style="text-align:center;">暂无数据</td></tr>';
    return;
  }
  
  const widthsPx = orderedColumns.map(col => getColumnWidthPx(col, columnWidthsMap));
  
  headerRow.innerHTML = orderedColumns.map((col, index) => 
    `<th class="resizable" style="min-width: ${widthsPx[index]}px; width: ${widthsPx[index]}px;">
      ${escapeHtml(col)}
      <div class="resize-handle" data-col-index="${index}"></div>
    </th>`
  ).join('');
  
  const dataTable = headerRow.closest('table');
  initColumnResize(dataTable);
  
  container.innerHTML = '';
  data.forEach((row, rowIndex) => {
    const tr = document.createElement('tr');
    try {
      tr.dataset.rowJson = JSON.stringify(row);
    } catch (e) {
      tr.dataset.rowJson = '{}';
    }
    orderedColumns.forEach((col, colIndex) => {
      const td = document.createElement('td');
      const w = widthsPx[colIndex];
      td.style.width = w + 'px';
      td.style.minWidth = w + 'px';
      const value = String(row[col] != null ? row[col] : '');
      td.textContent = value;
      td.title = value;
      if (value.length > 16) {
        td.classList.add('truncated');
      }
      td.dataset.fullValue = value;
      attachDataCellOpen(td, headerRow, col, value, rowIndex);
      
      tr.appendChild(td);
    });
    container.appendChild(tr);
  });
}

function initDragAndDrop(fieldsList, modal) {
  let draggedItem = null;
  let placeholder = null;
  let isDragging = false;
  
  function handleMouseDown(e) {
    if (e.button !== 0) return;
    if (e.target.closest('.field-checkbox') || e.target.closest('.field-actions')) return;
    
    isDragging = true;
    draggedItem = this;
    
    const rect = this.getBoundingClientRect();
    this.style.width = rect.width + 'px';
    this.style.height = rect.height + 'px';
    this.classList.add('dragging');
    
    placeholder = document.createElement('div');
    placeholder.className = 'field-item-placeholder';
    placeholder.style.height = rect.height + 'px';
    placeholder.style.border = '2px dashed var(--accent-primary)';
    placeholder.style.background = 'var(--bg-tertiary)';
    placeholder.style.margin = '0';
    
    this.parentNode.insertBefore(placeholder, this.nextSibling);
    
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'move';
    
    e.preventDefault();
  }
  
  function handleMouseMove(e) {
    if (!isDragging || !draggedItem) return;
    
    const afterElement = getDragAfterElement(fieldsList, e.clientY);
    
    if (afterElement == null) {
      fieldsList.appendChild(placeholder);
    } else {
      fieldsList.insertBefore(placeholder, afterElement);
    }
  }
  
  function handleMouseUp(e) {
    if (!isDragging || !draggedItem) return;
    
    isDragging = false;
    
    if (placeholder && placeholder.parentNode) {
      fieldsList.insertBefore(draggedItem, placeholder);
      placeholder.remove();
    }
    
    draggedItem.style.width = '';
    draggedItem.style.height = '';
    draggedItem.classList.remove('dragging');
    
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    
    draggedItem = null;
    placeholder = null;
  }
  
  function cleanup() {
    fieldsList.querySelectorAll('.field-item').forEach(item => {
      item.removeEventListener('mousedown', handleMouseDown);
    });
    document.removeEventListener('mousemove', handleMouseMove);
    document.removeEventListener('mouseup', handleMouseUp);
    modal.removeEventListener('remove', cleanup);
  }
  
  fieldsList.querySelectorAll('.field-item').forEach(item => {
    item.addEventListener('mousedown', handleMouseDown);
  });
  
  document.addEventListener('mousemove', handleMouseMove);
  document.addEventListener('mouseup', handleMouseUp);
  
  modal.addEventListener('remove', cleanup);
  
  const observer = new MutationObserver(function(mutations) {
    mutations.forEach(function(mutation) {
      if (mutation.type === 'childList' && !document.body.contains(modal)) {
        cleanup();
        observer.disconnect();
      }
    });
  });
  
  observer.observe(document.body, { childList: true });
}

function getDragAfterElement(container, y) {
  const draggableElements = [...container.querySelectorAll('.field-item:not(.dragging)')];
  
  return draggableElements.reduce((closest, child) => {
    const box = child.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    
    if (offset < 0 && offset > closest.offset) {
      return { offset: offset, element: child };
    } else {
      return closest;
    }
  }, { offset: Number.NEGATIVE_INFINITY }).element;
}

function initFieldActions(fieldsList) {
  fieldsList.addEventListener('click', function(e) {
    const moveUpBtn = e.target.closest('.move-up');
    const moveDownBtn = e.target.closest('.move-down');
    const deleteSortBtn = e.target.closest('.delete-sort');
    
    if (moveUpBtn) {
      const item = moveUpBtn.closest('.field-item');
      const prevItem = item.previousElementSibling;
      if (prevItem) {
        fieldsList.insertBefore(item, prevItem);
      }
    } else if (moveDownBtn) {
      const item = moveDownBtn.closest('.field-item');
      const nextItem = item.nextElementSibling;
      if (nextItem) {
        fieldsList.insertBefore(nextItem, item);
      }
    } else if (deleteSortBtn) {
      const item = deleteSortBtn.closest('.field-item');
      const field = item.getAttribute('data-field');
      const allItems = Array.from(fieldsList.querySelectorAll('.field-item'));
      const fieldNames = allItems.map(item => item.getAttribute('data-field'));
      const currentIndex = fieldNames.indexOf(field);
      
      const originalOrder = [...new Set([...fieldNames])];
      const newIndex = originalOrder.indexOf(field);
      
      if (currentIndex !== newIndex && newIndex !== -1) {
        const targetItem = allItems[newIndex];
        fieldsList.insertBefore(item, targetItem);
      }
    }
  });
}

function isSqlExecutionSummary(data) {
  return Array.isArray(data) &&
    data.length === 1 &&
    data[0] &&
    data[0].__aigo_result_type === 'execution';
}

function normalizeSqlExecutionSummary(data) {
  if (!isSqlExecutionSummary(data)) {
    return data;
  }

  const row = { ...data[0] };
  delete row.__aigo_result_type;
  return [row];
}

async function renderTableData(data, headerRow, container, queryType = 'mysql', dataSource = null) {
  const activeTab = tabs.find(function(t) {
    return document.getElementById(t.id + '_dataHeaderRow') === headerRow;
  });
  if (activeTab && dataSource) {
    activeTab.lastDataSource = dataSource;
  }

  data = normalizeSqlExecutionSummary(data);

  if (data.length === 0) {
    headerRow.innerHTML = '<th>-</th>';
    container.innerHTML = '<tr><td style="text-align:center;">暂无数据</td></tr>';
    if (activeTab) {
      activeTab.lastResultColumns = [];
    }
    return;
  }
  
  const columns = Object.keys(data[0]);
  if (activeTab) {
    activeTab.lastResultColumns = columns;
  }
  
  let savedColumnWidths = {};
  if (activeTab && queryType !== 'redis') {
    const config = await loadFieldsConfig(activeTab, columns);
    savedColumnWidths = config.columnWidths || {};
    const orderedColumns = config.fieldOrder.filter(function(field) {
      return config.visibleFields.includes(field);
    });
    
    if (orderedColumns.length > 0) {
      const pkCols = activeTab && activeTab.primaryKeyColumns ? activeTab.primaryKeyColumns : [];
      const filteredData = data.map(function(row) {
        const filteredRow = {};
        orderedColumns.forEach(function(field) {
          if (field in row) {
            filteredRow[field] = row[field];
          }
        });
        pkCols.forEach(function(pk) {
          if (pk in row && !Object.prototype.hasOwnProperty.call(filteredRow, pk)) {
            filteredRow[pk] = row[pk];
          }
        });
        return filteredRow;
      });
      
      renderTableDataWithOrder(filteredData, headerRow, container, orderedColumns, dataSource, savedColumnWidths);
      return;
    }
  }
  
  if (queryType === 'redis' && columns.includes('命令') && columns.includes('结果')) {
    headerRow.innerHTML = `
      <th style="width: 30%; min-width: 150px;">命令</th>
      <th style="width: 70%;">结果</th>
    `;
    
    const tabIdFromHeader = headerRow.id.replace(/_dataHeaderRow$/, '');
    container.innerHTML = '';
    data.forEach(function(row) {
      const tr = document.createElement('tr');
      try {
        tr.dataset.rowJson = JSON.stringify(row);
      } catch (e) {
        tr.dataset.rowJson = '{}';
      }
      const command = String(row['命令'] || '');
      const result = String(row['结果'] || '');
      
      const cmdTd = document.createElement('td');
      cmdTd.className = 'monospace data-cell-clickable';
      cmdTd.textContent = command;
      cmdTd.title = command;
      cmdTd.dataset.fullValue = command;
      cmdTd.addEventListener('click', function() {
        showDataDetail('命令', command, { tabId: tabIdFromHeader, row: row, readOnly: true });
      });
      
      const resultTd = document.createElement('td');
      resultTd.className = 'monospace pre-wrap';
      resultTd.textContent = result;
      resultTd.title = result;
      if (result.length > 100) {
        resultTd.classList.add('truncated');
      }
      resultTd.dataset.fullValue = result;
      resultTd.classList.add('data-cell-clickable');
      resultTd.addEventListener('click', function() {
        showDataDetail('结果', result, { tabId: tabIdFromHeader, row: row, readOnly: true });
      });
      
      tr.appendChild(cmdTd);
      tr.appendChild(resultTd);
      container.appendChild(tr);
    });
    return;
  }
  
  const columnWidthsPx = columns.map(col => getColumnWidthPx(col, savedColumnWidths));
  
  headerRow.innerHTML = columns.map((col, index) => 
    `<th class="resizable" style="min-width: ${columnWidthsPx[index]}px; width: ${columnWidthsPx[index]}px;">
      ${escapeHtml(col)}
      <div class="resize-handle" data-col-index="${index}"></div>
    </th>`
  ).join('');
  
  const dataTable = headerRow.closest('table');
  initColumnResize(dataTable);
  
  container.innerHTML = '';
  data.forEach((row, rowIndex) => {
    const tr = document.createElement('tr');
    try {
      tr.dataset.rowJson = JSON.stringify(row);
    } catch (e) {
      tr.dataset.rowJson = '{}';
    }
    columns.forEach((col, colIndex) => {
      const td = document.createElement('td');
      const w = columnWidthsPx[colIndex];
      td.style.width = w + 'px';
      td.style.minWidth = w + 'px';
      const value = String(row[col] != null ? row[col] : '');
      td.textContent = value;
      td.title = value;
      if (value.length > 16) {
        td.classList.add('truncated');
      }
      td.dataset.fullValue = value;
      attachDataCellOpen(td, headerRow, col, value, rowIndex);
      
      tr.appendChild(td);
    });
    container.appendChild(tr);
  });
}

function showDataDetail(colName, value, ctx) {
  ctx = ctx || {};
  const modal = document.getElementById('dataDetailModal');
  const titleEl = document.getElementById('dataDetailTitle') || modal.querySelector('.modal-header');
  const valueInput = document.getElementById('dataDetailValueInput');
  const sqlTa = document.getElementById('dataDetailSql');
  const sqlSection = document.getElementById('dataDetailSqlSection');
  const errEl = document.getElementById('dataDetailExecError');
  const closeBtn = document.getElementById('closeDataDetailModal');
  const copyBtn = document.getElementById('copyDataDetail');
  const submitBtn = document.getElementById('submitDataDetail');

  if (valueInput && valueInput._dataDetailInput) {
    valueInput.removeEventListener('input', valueInput._dataDetailInput);
    valueInput._dataDetailInput = null;
  }

  const readOnlyForced = ctx.readOnly === true;
  const editable = !readOnlyForced && canEditDataCell(ctx);
  const tab = ctx.tabId ? tabs.find(function(t) { return t.id === ctx.tabId; }) : null;

  dataDetailContext = null;
  if (errEl) errEl.textContent = '';

  if (titleEl) titleEl.textContent = '字段: ' + colName;

  const descEl = document.getElementById('dataDetailFieldDesc');
  if (descEl) {
    const desc = tab && tab.fieldDescriptions && tab.fieldDescriptions[colName];
    if (desc) {
      descEl.textContent = desc;
      descEl.style.display = '';
    } else {
      descEl.textContent = '';
      descEl.style.display = 'none';
    }
  }

  const displayVal = cellValueToEditString(
    ctx.row && Object.prototype.hasOwnProperty.call(ctx.row, colName) ? ctx.row[colName] : value
  );
  if (valueInput) {
    valueInput.value = displayVal;
    valueInput.readOnly = readOnlyForced || !editable;
  }
  if (sqlTa) sqlTa.value = '';
  if (sqlSection) sqlSection.style.display = editable ? '' : 'none';
  if (submitBtn) {
    submitBtn.style.display = editable ? '' : 'none';
    submitBtn.disabled = true;
  }

  if (editable && tab && ctx.row) {
    dataDetailContext = {
      tabId: ctx.tabId,
      colName: colName,
      oldRow: JSON.parse(JSON.stringify(ctx.row)),
      tableName: tab.tableName,
      connectionId: tab.connectionId,
      dbName: tab.dbName,
      primaryKeyColumns: tab.primaryKeyColumns ? tab.primaryKeyColumns.slice() : []
    };
  }

  const hintEl = document.getElementById('dataDetailReadonlyHint');
  if (hintEl) {
    const conn = tab ? getConnectionById(tab.connectionId) : null;
    const isSqlTab =
      !readOnlyForced &&
      tab &&
      conn &&
      (conn.db_type === 'mysql' || conn.db_type === 'postgres' || conn.db_type === 'postgresql') &&
      tab.type === 'data' &&
      conn.db_type !== 'redis';
    if (isSqlTab && !editable) {
      const pkCols = tab.primaryKeyColumns;
      if (!pkCols || pkCols.length === 0) {
        hintEl.textContent = '该表未检测到主键，无法在线更新。';
      } else if (!rowHasAllPrimaryKeys(ctx.row, pkCols)) {
        hintEl.textContent =
          '当前查询结果未包含完整主键列（' + pkCols.join(', ') + '），无法在线更新。请确保 SELECT 中包含所有主键列。';
      } else {
        hintEl.textContent = '';
      }
    } else {
      hintEl.textContent = '';
    }
  }

  // 先 clone & replace 按钮（清除旧事件），再定义 syncSqlAndSubmitState 引用新节点
  const newCloseBtn = closeBtn.cloneNode(true);
  const newCopyBtn = copyBtn.cloneNode(true);
  const newSubmitBtn = submitBtn ? submitBtn.cloneNode(true) : null;
  closeBtn.parentNode.replaceChild(newCloseBtn, closeBtn);
  copyBtn.parentNode.replaceChild(newCopyBtn, copyBtn);
  if (submitBtn && newSubmitBtn) submitBtn.parentNode.replaceChild(newSubmitBtn, submitBtn);

  function syncSqlAndSubmitState() {
    if (!editable || !dataDetailContext || !sqlTa || !newSubmitBtn || !valueInput) return;
    const orig = cellValueToEditString(dataDetailContext.oldRow[dataDetailContext.colName]);
    const cur = valueInput.value;
    const dirty = cur !== orig;
    if (dirty) {
      try {
        sqlTa.value = buildUpdateSql(
          dataDetailContext.tableName,
          dataDetailContext.colName,
          cur,
          dataDetailContext.oldRow,
          dataDetailContext.primaryKeyColumns,
          (getConnectionById(dataDetailContext.connectionId) || {}).db_type
        );
      } catch (e) {
        sqlTa.value = '-- 生成 SQL 失败: ' + e;
      }
    } else {
      sqlTa.value = '';
    }
    newSubmitBtn.disabled = !dirty;
    newSubmitBtn.style.display = dirty ? '' : 'none';
  }

  modal.classList.add('active');
  syncSqlAndSubmitState();

  if (valueInput) {
    valueInput.removeEventListener('input', valueInput._dataDetailInput);
    valueInput._dataDetailInput = syncSqlAndSubmitState;
    valueInput.addEventListener('input', syncSqlAndSubmitState);
  }

  newCloseBtn.addEventListener('click', function() {
    if (valueInput && valueInput._dataDetailInput) {
      valueInput.removeEventListener('input', valueInput._dataDetailInput);
      valueInput._dataDetailInput = null;
    }
    modal.classList.remove('active');
    dataDetailContext = null;
  });

  newCopyBtn.addEventListener('click', function() {
    const text = valueInput ? valueInput.value : String(value);
    navigator.clipboard.writeText(text).then(function() {
      if (valueInput && valueInput._dataDetailInput) {
        valueInput.removeEventListener('input', valueInput._dataDetailInput);
        valueInput._dataDetailInput = null;
      }
      modal.classList.remove('active');
      dataDetailContext = null;
    }).catch(function(err) {
      console.error('复制失败:', err);
      alert('复制失败，请检查剪贴板权限或手动选择内容复制。');
    });
  });

  if (newSubmitBtn) {
    newSubmitBtn.addEventListener('click', async function() {
      if (!dataDetailContext || newSubmitBtn.disabled) return;
      const sql = sqlTa ? sqlTa.value.trim() : '';
      if (!sql) return;
      if (errEl) errEl.textContent = '';
      if (typeof QueryDestructiveConfirm !== 'undefined' && QueryDestructiveConfirm.needsConfirm('sql', sql)) {
        if (!confirm(QueryDestructiveConfirm.getMessage('sql'))) return;
      }
      newSubmitBtn.disabled = true;
      try {
        const { invoke } = getTauriApi();
        await invoke('execute_sql_query', {
          connectionId: dataDetailContext.connectionId,
          dbName: dataDetailContext.dbName,
          sql: sql
        });
        showDbToast('执行成功');
        if (valueInput && valueInput._dataDetailInput) {
          valueInput.removeEventListener('input', valueInput._dataDetailInput);
          valueInput._dataDetailInput = null;
        }
        modal.classList.remove('active');
        dataDetailContext = null;
        await reloadTabGrid(ctx.tabId);
      } catch (err) {
        if (errEl) errEl.textContent = String(err);
        newSubmitBtn.disabled = false;
      }
    });
  }

  modal.onclick = function(e) {
    if (e.target === modal) {
      modal.classList.remove('active');
      dataDetailContext = null;
      if (valueInput && valueInput._dataDetailInput) {
        valueInput.removeEventListener('input', valueInput._dataDetailInput);
      }
    }
  };
}

function initColumnResize(tableEl) {
  if (!tableEl) return;
  const handles = tableEl.querySelectorAll('.resize-handle');
  
  handles.forEach(handle => {
    handle.addEventListener('mousedown', function(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      
      const colIndex = parseInt(handle.getAttribute('data-col-index'), 10);
      if (Number.isNaN(colIndex)) return;
      
      const th = handle.parentElement;
      if (!th || th.tagName !== 'TH') return;
      
      const startX = e.pageX;
      const startWidth = th.offsetWidth;
      
      handle.classList.add('dragging');
      
      function applyColumnWidth(px) {
        const w = Math.max(50, Math.round(px));
        th.style.width = w + 'px';
        th.style.minWidth = w + 'px';
        const tbody = tableEl.tBodies[0];
        if (!tbody) return;
        for (let r = 0; r < tbody.rows.length; r++) {
          const cell = tbody.rows[r].cells[colIndex];
          if (cell) {
            cell.style.width = w + 'px';
            cell.style.minWidth = w + 'px';
          }
        }
      }
      
      const mouseMoveHandler = function(e) {
        applyColumnWidth(startWidth + (e.pageX - startX));
      };
      
      const mouseUpHandler = function() {
        handle.classList.remove('dragging');
        document.removeEventListener('mousemove', mouseMoveHandler);
        document.removeEventListener('mouseup', mouseUpHandler);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        persistColumnWidthsFromTable(tableEl).catch(function(err) {
          console.error('persistColumnWidthsFromTable', err);
        });
      };
      
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('mousemove', mouseMoveHandler);
      document.addEventListener('mouseup', mouseUpHandler);
    });
  });
}

function escapeHtml(text) {
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  };
  return String(text).replace(/[&<>"']/g, m => map[m]);
}

function initDisconnectModal() {
  const disconnectBtn = document.getElementById('disconnectBtn');
  const disconnectModal = document.getElementById('disconnectModal');
  const closeBtn = document.getElementById('closeDisconnectModal');
  const connectionList = document.getElementById('connectionList');
  
  disconnectBtn.addEventListener('click', async function() {
    disconnectModal.classList.add('active');
    await loadConnectionList();
  });
  
  closeBtn.addEventListener('click', function() {
    disconnectModal.classList.remove('active');
  });
  
  disconnectModal.addEventListener('click', function(e) {
    if (e.target === disconnectModal) {
      disconnectModal.classList.remove('active');
    }
  });
}

async function loadConnectionList() {
  const connectionList = document.getElementById('connectionList');
  
  try {
    const { invoke } = getTauriApi();
    const connections = await invoke('get_connections');
    
    if (connections.length === 0) {
      connectionList.innerHTML = '<div class="empty-connections">暂无连接</div>';
      return;
    }
    
    connectionList.innerHTML = '';
    connections.forEach(conn => {
      const item = document.createElement('div');
      item.className = 'connection-list-item';
      item.innerHTML = `
        <div class="connection-info">
          <div class="connection-name">${conn.name}</div>
          <div class="connection-details">ID: ${conn.id} | 类型: ${conn.db_type.toUpperCase()} | URL: ${conn.url}</div>
        </div>
        <button class="disconnect-action-btn" data-connection-id="${conn.id}">断开</button>
      `;
      
      const disconnectBtn = item.querySelector('.disconnect-action-btn');
      disconnectBtn.addEventListener('click', function() {
        const connectionId = this.getAttribute('data-connection-id');
        disconnectConnection(connectionId);
      });
      
      connectionList.appendChild(item);
    });
  } catch (error) {
    console.error('加载连接列表时出错:', error);
    connectionList.innerHTML = '<div class="empty-connections">加载失败</div>';
  }
}

async function disconnectConnection(connectionId) {
  if (!confirm('确定要断开此连接吗？')) {
    return;
  }
  
  try {
    const { invoke } = getTauriApi();
    const result = await invoke('delete_connection', { connectionId: connectionId });
    console.log('连接已断开:', result);
    loadedDatabasesCache.delete(connectionId);
    expandedConnectionIds.delete(connectionId);
    await loadConnectionList();
    await loadConnections();
  } catch (error) {
    console.error('断开连接时出错:', error);
    alert('断开连接失败: ' + error);
  }
}

// =====================================================================
// 数据 tab 的 GUI 查询构建器 + AI 自然语言输入框
// 设计：GUI 控件常驻显示，与 SQL 编辑器无切换概念。
// - 任何 GUI 控件变更 → buildGuiSql + 写入 SQL 编辑器（覆盖编辑器当前文本）
// - SQL 编辑器手改 → 不动 GUI 控件
// - 点"执行" → 永远执行 SQL 编辑器中的文本（不管它是 GUI 生成的还是手写的）
// =====================================================================

const WHERE_OPERATORS = [
  { value: '=',           label: '=',           hasValue: true,  isList: false },
  { value: '!=',          label: '!=',          hasValue: true,  isList: false },
  { value: '>',           label: '>',           hasValue: true,  isList: false },
  { value: '>=',          label: '>=',          hasValue: true,  isList: false },
  { value: '<',           label: '<',           hasValue: true,  isList: false },
  { value: '<=',          label: '<=',          hasValue: true,  isList: false },
  { value: 'LIKE',        label: 'LIKE',        hasValue: true,  isList: false },
  { value: 'NOT LIKE',    label: 'NOT LIKE',    hasValue: true,  isList: false },
  { value: 'IN',          label: 'IN',          hasValue: true,  isList: true  },
  { value: 'NOT IN',      label: 'NOT IN',      hasValue: true,  isList: true  },
  { value: 'IS NULL',     label: 'IS NULL',     hasValue: false, isList: false },
  { value: 'IS NOT NULL', label: 'IS NOT NULL', hasValue: false, isList: false }
];

function getOrInitGuiState(tab) {
  if (!tab.gui) {
    tab.gui = {
      selectColumns: 'all',  // 'all' | string[]
      where: [],             // [{ col, op, value, conj: 'AND' | 'OR' }]
      orderBy: [],           // [{ col, dir: 'ASC' | 'DESC' }]
      limit: null            // null/'' 表示不加 LIMIT 子句；正整数表示 LIMIT n
    };
  }
  return tab.gui;
}

function initGuiBuilder(tabId, _dbType) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return;

  const aiInput = document.getElementById(tabId + '_aiNlInput');
  const fieldsPickBtn = document.getElementById(tabId + '_guiFieldsPickBtn');
  const addWhereBtn = document.getElementById(tabId + '_guiAddWhereBtn');
  const addOrderBtn = document.getElementById(tabId + '_guiAddOrderBtn');
  const limitInput = document.getElementById(tabId + '_guiLimitInput');

  // 非 SQL 数据库（redis）不会渲染 GUI 控件，DOM 元素不存在则跳过绑定
  if (!fieldsPickBtn) return;

  // AI 输入框现在与 SQL 编辑器视觉合一，触发只通过回车（按钮被去掉了）
  if (aiInput) {
    aiInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAiNlClick(tabId);
      }
    });
  }

  fieldsPickBtn.addEventListener('click', function() { openFieldsPickerModal(tabId); });

  if (addWhereBtn) {
    addWhereBtn.addEventListener('click', function() {
      const g = getOrInitGuiState(tab);
      const firstCol = (tab.columns && tab.columns[0]) || '';
      g.where.push({ col: firstCol, op: '=', value: '', conj: 'AND' });
      renderGuiWhereRows(tabId);
      syncGuiToSql(tabId);
    });
  }
  if (addOrderBtn) {
    addOrderBtn.addEventListener('click', function() {
      const g = getOrInitGuiState(tab);
      const firstCol = (tab.columns && tab.columns[0]) || '';
      g.orderBy.push({ col: firstCol, dir: 'ASC' });
      renderGuiOrderRows(tabId);
      syncGuiToSql(tabId);
    });
  }

  if (limitInput) {
    limitInput.addEventListener('input', function() {
      const g = getOrInitGuiState(tab);
      const v = limitInput.value.trim();
      g.limit = v === '' ? null : Math.max(1, parseInt(v, 10) || 0) || null;
      syncGuiToSql(tabId);
    });
  }
}

/** 表字段列表到达后，让 GUI 控件中的 col select 选项重新渲染 */
function refreshGuiBuilderColumns(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return;
  // GUI 控件可能不存在（redis tab）—— DOM 没找到就跳过
  if (!document.getElementById(tabId + '_guiWhereRows')) return;
  renderGuiBuilder(tabId);
}

function renderGuiBuilder(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return;
  getOrInitGuiState(tab);
  renderGuiFieldsSummary(tabId);
  renderGuiWhereRows(tabId);
  renderGuiOrderRows(tabId);
  syncGuiToSql(tabId);
}

function renderGuiFieldsSummary(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  const summary = document.getElementById(tabId + '_guiFieldsSummary');
  if (!tab || !summary) return;
  const g = getOrInitGuiState(tab);
  if (g.selectColumns === 'all') {
    summary.textContent = '所有字段';
    summary.title = '*';
  } else if (Array.isArray(g.selectColumns) && g.selectColumns.length > 0) {
    summary.textContent = g.selectColumns.join(', ');
    summary.title = g.selectColumns.join(', ');
  } else {
    summary.textContent = '未选择字段';
    summary.title = '';
  }
}

function renderGuiWhereRows(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  const wrap = document.getElementById(tabId + '_guiWhereRows');
  if (!tab || !wrap) return;
  const g = getOrInitGuiState(tab);
  wrap.innerHTML = '';
  g.where.forEach(function(_row, idx) {
    wrap.appendChild(buildGuiWhereRow(tabId, idx));
  });
}

function buildGuiWhereRow(tabId, idx) {
  const tab = tabs.find(t => t.id === tabId);
  const g = getOrInitGuiState(tab);
  const row = g.where[idx];
  const opMeta = WHERE_OPERATORS.find(o => o.value === row.op) || WHERE_OPERATORS[0];

  const wrapper = document.createElement('div');
  wrapper.className = 'gui-row';

  if (idx > 0) {
    const conjSelect = document.createElement('select');
    conjSelect.className = 'gui-row-conj';
    ['AND', 'OR'].forEach(function(c) {
      const opt = document.createElement('option');
      opt.value = c; opt.textContent = c;
      if (c === row.conj) opt.selected = true;
      conjSelect.appendChild(opt);
    });
    conjSelect.addEventListener('change', function() {
      row.conj = conjSelect.value;
      syncGuiToSql(tabId);
    });
    wrapper.appendChild(conjSelect);
  } else {
    const spacer = document.createElement('span');
    spacer.style.minWidth = '60px';
    wrapper.appendChild(spacer);
  }

  const colSelect = document.createElement('select');
  colSelect.className = 'gui-row-col';
  (tab.columns || []).forEach(function(c) {
    const opt = document.createElement('option');
    opt.value = c; opt.textContent = c;
    if (c === row.col) opt.selected = true;
    colSelect.appendChild(opt);
  });
  colSelect.addEventListener('change', function() {
    row.col = colSelect.value;
    syncGuiToSql(tabId);
  });
  wrapper.appendChild(colSelect);

  const opSelect = document.createElement('select');
  opSelect.className = 'gui-row-op';
  WHERE_OPERATORS.forEach(function(o) {
    const opt = document.createElement('option');
    opt.value = o.value; opt.textContent = o.label;
    if (o.value === row.op) opt.selected = true;
    opSelect.appendChild(opt);
  });
  opSelect.addEventListener('change', function() {
    row.op = opSelect.value;
    renderGuiWhereRows(tabId);
    syncGuiToSql(tabId);
  });
  wrapper.appendChild(opSelect);

  if (opMeta.hasValue) {
    const valInput = document.createElement('input');
    valInput.type = 'text';
    valInput.placeholder = opMeta.isList ? '逗号分隔，如 1,2,3' : '值';
    valInput.value = row.value || '';
    valInput.style.flex = '1';
    valInput.style.minWidth = '80px';
    valInput.addEventListener('input', function() {
      row.value = valInput.value;
      syncGuiToSql(tabId);
    });
    wrapper.appendChild(valInput);
    
    // 自动补全：从该列实际数据中取 distinct 值作为下拉候选
    if (row.col) {
      const dlId = tabId + '_dl_' + Math.random().toString(36).slice(2, 9);
      valInput.setAttribute('list', dlId);
      const dl = document.createElement('datalist');
      dl.id = dlId;
      dl.setAttribute('data-tab', tabId);
      dl.setAttribute('data-col', row.col);
      wrapper.appendChild(dl);
      fillDatalistForColumn(tabId, row.col, dl);
    }
  } else {
    const spacer = document.createElement('span');
    spacer.style.flex = '1';
    wrapper.appendChild(spacer);
  }

  const del = document.createElement('button');
  del.className = 'gui-row-del';
  del.title = '删除条件';
  del.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"></path></svg>';
  del.addEventListener('click', function() {
    g.where.splice(idx, 1);
    renderGuiWhereRows(tabId);
    syncGuiToSql(tabId);
  });
  wrapper.appendChild(del);

  return wrapper;
}

function renderGuiOrderRows(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  const wrap = document.getElementById(tabId + '_guiOrderRows');
  if (!tab || !wrap) return;
  const g = getOrInitGuiState(tab);
  wrap.innerHTML = '';
  g.orderBy.forEach(function(_row, idx) {
    wrap.appendChild(buildGuiOrderRow(tabId, idx));
  });
}

function buildGuiOrderRow(tabId, idx) {
  const tab = tabs.find(t => t.id === tabId);
  const g = getOrInitGuiState(tab);
  const row = g.orderBy[idx];
  const wrapper = document.createElement('div');
  wrapper.className = 'gui-row';

  const colSelect = document.createElement('select');
  colSelect.className = 'gui-row-col';
  (tab.columns || []).forEach(function(c) {
    const opt = document.createElement('option');
    opt.value = c; opt.textContent = c;
    if (c === row.col) opt.selected = true;
    colSelect.appendChild(opt);
  });
  colSelect.addEventListener('change', function() {
    row.col = colSelect.value;
    syncGuiToSql(tabId);
  });
  wrapper.appendChild(colSelect);

  const dirSelect = document.createElement('select');
  dirSelect.className = 'gui-row-dir';
  ['ASC', 'DESC'].forEach(function(d) {
    const opt = document.createElement('option');
    opt.value = d; opt.textContent = d;
    if (d === row.dir) opt.selected = true;
    dirSelect.appendChild(opt);
  });
  dirSelect.addEventListener('change', function() {
    row.dir = dirSelect.value;
    syncGuiToSql(tabId);
  });
  wrapper.appendChild(dirSelect);

  const spacer = document.createElement('span');
  spacer.style.flex = '1';
  wrapper.appendChild(spacer);

  const del = document.createElement('button');
  del.className = 'gui-row-del';
  del.title = '删除排序';
  del.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"></path></svg>';
  del.addEventListener('click', function() {
    g.orderBy.splice(idx, 1);
    renderGuiOrderRows(tabId);
    syncGuiToSql(tabId);
  });
  wrapper.appendChild(del);

  return wrapper;
}

/**
 * 给 WHERE 值输入框关联的 datalist 填充候选值。
 * 候选来源：当前 tab 已经查询并加载到表格中的数据 (tab.currentPageData)，
 * 不再额外发一条 SELECT DISTINCT—— 避免大表 / 无索引列上拖慢用户体验，
 * 同时保持与"字段补全"一致的"基于已见数据"语义。
 */
function fillDatalistForColumn(tabId, col, datalistEl) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab || !col || !datalistEl) return;
  const rows = Array.isArray(tab.currentPageData) ? tab.currentPageData : [];
  if (rows.length === 0) return;
  
  const seen = new Set();
  const values = [];
  for (const r of rows) {
    if (!r || r[col] == null) continue;
    const v = String(r[col]);
    if (v === '' || seen.has(v)) continue;
    seen.add(v);
    values.push(v);
    if (values.length >= 100) break;
  }
  datalistEl.innerHTML = values
    .map(v => '<option value="' + escapeHtml(v) + '"></option>')
    .join('');
}

/** GUI 控件变更后调用：根据当前 GUI 状态生成 SQL，覆盖到 SQL 编辑器中 */
function syncGuiToSql(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return;
  const sql = (buildGuiSql(tab) || '').trim();
  if (!sql) return;
  const editor = tab.editor;
  if (editor && typeof editor.setValue === 'function') {
    editor.setValue(sql);
  }
}

/** SQL 字符串字面量转义：单引号变为两个 */
function escapeSqlString(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/** 数字直接、其他形式包成字符串字面量 */
function guiValueLiteral(raw) {
  const s = String(raw).trim();
  if (s === '') return "''";
  if (/^-?\d+(\.\d+)?$/.test(s)) return s;
  return escapeSqlString(s);
}

function buildGuiSql(tab) {
  if (!tab || !tab.gui || !tab.tableName) return '';
  const dbType = (getConnectionById(tab.connectionId) || {}).db_type || 'mysql';
  const isPg = dbType === 'postgres' || dbType === 'postgresql';
  const quote = isPg ? quotePgIdent : quoteIdent;
  const g = tab.gui;

  let cols;
  if (g.selectColumns === 'all' || !Array.isArray(g.selectColumns) || g.selectColumns.length === 0) {
    cols = '*';
  } else {
    cols = g.selectColumns.map(quote).join(', ');
  }

  let sql = 'SELECT ' + cols + ' FROM ' + quote(tab.tableName);

  const whereParts = [];
  g.where.forEach(function(row, idx) {
    if (!row.col || !row.op) return;
    const opMeta = WHERE_OPERATORS.find(o => o.value === row.op);
    if (!opMeta) return;
    let frag;
    if (!opMeta.hasValue) {
      frag = quote(row.col) + ' ' + row.op;
    } else if (opMeta.isList) {
      const items = String(row.value || '').split(',').map(s => s.trim()).filter(Boolean);
      if (items.length === 0) return;
      frag = quote(row.col) + ' ' + row.op + ' (' + items.map(guiValueLiteral).join(', ') + ')';
    } else {
      if (String(row.value || '') === '') return;
      frag = quote(row.col) + ' ' + row.op + ' ' + guiValueLiteral(row.value);
    }
    if (whereParts.length === 0) {
      whereParts.push(frag);
    } else {
      whereParts.push((row.conj || 'AND') + ' ' + frag);
    }
  });
  if (whereParts.length > 0) {
    sql += ' WHERE ' + whereParts.join(' ');
  }

  const orderParts = g.orderBy
    .filter(r => r.col)
    .map(r => quote(r.col) + ' ' + (r.dir === 'DESC' ? 'DESC' : 'ASC'));
  if (orderParts.length > 0) {
    sql += ' ORDER BY ' + orderParts.join(', ');
  }

  // LIMIT 仅在 GUI 用户显式填写时生效；空表示不加 LIMIT 子句，
  // 让翻页通道（外层 LIMIT/OFFSET 包子查询）自由控制取数。
  const limitNum = parseInt(g.limit, 10);
  if (Number.isFinite(limitNum) && limitNum > 0) {
    sql += ' LIMIT ' + limitNum;
  }

  return sql;
}

function openFieldsPickerModal(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return;
  const g = getOrInitGuiState(tab);
  const allCols = tab.columns || [];

  if (allCols.length === 0) {
    alert('字段列表尚未加载，请稍候');
    return;
  }

  const isSelected = function(c) {
    return g.selectColumns === 'all' || (Array.isArray(g.selectColumns) && g.selectColumns.includes(c));
  };

  const modal = document.createElement('div');
  modal.className = 'modal active';
  modal.style.display = 'flex';
  modal.innerHTML = `
    <div class="modal-content" style="max-width: 480px;">
      <div class="modal-header">
        <h3 class="modal-title">选择要查询的字段</h3>
        <button class="modal-close" type="button">×</button>
      </div>
      <div class="modal-body">
        <div class="gui-fields-modal-body">
          <div class="gui-fields-modal-toolbar">
            <button class="btn btn-secondary btn-xs" data-action="select-all">全选</button>
            <button class="btn btn-secondary btn-xs" data-action="select-none">全不选</button>
          </div>
          <div class="gui-fields-modal-list">
            ${allCols.map(c => `<label><input type="checkbox" value="${escapeHtml(c)}" ${isSelected(c) ? 'checked' : ''}><span>${escapeHtml(c)}</span></label>`).join('')}
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" data-action="cancel">取消</button>
        <button class="btn btn-primary" data-action="confirm">确定</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const close = function() { modal.remove(); };
  modal.querySelector('.modal-close').addEventListener('click', close);
  modal.querySelector('[data-action="cancel"]').addEventListener('click', close);
  modal.addEventListener('click', function(e) { if (e.target === modal) close(); });

  modal.querySelector('[data-action="select-all"]').addEventListener('click', function() {
    modal.querySelectorAll('input[type=checkbox]').forEach(function(cb) { cb.checked = true; });
  });
  modal.querySelector('[data-action="select-none"]').addEventListener('click', function() {
    modal.querySelectorAll('input[type=checkbox]').forEach(function(cb) { cb.checked = false; });
  });

  modal.querySelector('[data-action="confirm"]').addEventListener('click', function() {
    const checked = Array.from(modal.querySelectorAll('input[type=checkbox]:checked')).map(cb => cb.value);
    g.selectColumns = (checked.length === allCols.length) ? 'all' : checked;
    close();
    renderGuiBuilder(tabId);
  });
}

function buildSchemaHint(tab) {
  if (!tab || !tab.tableName) return '';
  const lines = ['表名: ' + tab.tableName];
  const struct = Array.isArray(tab.structure) ? tab.structure : null;
  if (struct && struct.length) {
    lines.push('字段:');
    struct.forEach(function(f) {
      const parts = [f.field];
      if (f.type) {
        parts.push(f.type + (f.length && f.length !== '-' ? '(' + f.length + ')' : ''));
      }
      if (f.constraints) parts.push(f.constraints);
      if (f.description) parts.push('// ' + f.description);
      lines.push('  - ' + parts.join(' '));
    });
  } else if (Array.isArray(tab.columns) && tab.columns.length) {
    lines.push('字段: ' + tab.columns.join(', '));
  }
  return lines.join('\n');
}

function setAiInputBusy(aiInput, busy) {
  if (!aiInput) return;
  const group = aiInput.closest('.unified-input-group');
  if (busy) {
    aiInput.disabled = true;
    aiInput.dataset.originalPlaceholder = aiInput.placeholder;
    aiInput.placeholder = '正在请求 AI 生成…';
    if (group) group.classList.add('ai-busy');
  } else {
    aiInput.disabled = false;
    if (aiInput.dataset.originalPlaceholder) {
      aiInput.placeholder = aiInput.dataset.originalPlaceholder;
      delete aiInput.dataset.originalPlaceholder;
    }
    if (group) group.classList.remove('ai-busy');
  }
}

async function handleAiNlClick(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return;
  const aiInput = document.getElementById(tabId + '_aiNlInput');
  if (!aiInput) return;
  if (aiInput.disabled) return;
  const nl = aiInput.value.trim();
  if (!nl) {
    aiInput.focus();
    return;
  }

  const conn = getConnectionById(tab.connectionId);
  const dbType = (conn && conn.db_type) || 'mysql';
  const schemaHint = buildSchemaHint(tab);

  setAiInputBusy(aiInput, true);
  try {
    const { invoke } = getTauriApi();
    const sql = await invoke('generate_sql_from_nl', {
      connectionId: tab.connectionId,
      dbName: tab.dbName,
      nl: nl,
      dbType: dbType,
      schemaHint: schemaHint || null
    });
    if (tab.editor) {
      tab.editor.setValue(sql);
      tab.editor.focus();
    }
    aiInput.value = '';
    showDbToast('已生成 SQL，请检查后执行');
  } catch (err) {
    showDbToast('AI 生成失败：' + String(err));
  } finally {
    setAiInputBusy(aiInput, false);
  }
}
