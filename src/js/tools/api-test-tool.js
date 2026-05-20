function ensureTauriCompat() {
  if (typeof window === 'undefined') return null;
  var tauri = window.__TAURI__ ||
    (window.parent && window.parent !== window ? window.parent.__TAURI__ : undefined);
  if (!tauri) return null;
  if (!window.__TAURI__) window.__TAURI__ = tauri;
  if (!tauri.core) {
    if (tauri.core && typeof tauri.core.invoke === 'function') {
      window.__TAURI__.core = tauri.core;
    } else if (typeof tauri.invoke === 'function') {
      window.__TAURI__.core = { invoke: tauri.invoke.bind(tauri) };
    }
  }
  return window.__TAURI__;
}
function getTauriApi() {
  var t = ensureTauriCompat();
  var invoke = t && t.core && typeof t.core.invoke === 'function' ? t.core.invoke.bind(t.core) : null;
  return { invoke: invoke };
}
ensureTauriCompat();

/* ================================================================
   ApiTestTool – 接口测试工具（重写）
   布局：左侧边栏(200px) | 右侧主区(flex:1)
         主区内上下分：请求编辑区(flex:1) / 响应区(flex:0 0 40%)
   ================================================================ */

class ApiTestTool extends BaseTool {
  constructor() {
    super({
      id: 'api-test',
      title: '接口测试',
      description: 'HTTP接口调试工具，支持分组管理和JS测试脚本',
      category: '开发工具',
      icon: '🔌',
      render: () => this._html(),
      onOpen: () => this._init(),
      onClose: () => this._destroy()
    });
    this.groups = [];
    this.req = null;
    this.lastResp = null;
    this._boundEsc = null;
  }

  /* ---------- helpers ---------- */
  _esc(s) { if (!s) return ''; var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  _$(id) { return document.getElementById(id); }
  _bytes(n) {
    if (!n) return '0 B';
    var k = 1024, s = ['B','KB','MB','GB'], i = Math.floor(Math.log(n)/Math.log(k));
    return (n / Math.pow(k,i)).toFixed(1) + ' ' + s[i];
  }

  _renderRespHeaders(headers) {
    var el = this._$('AT_rheaders');
    if (!headers || typeof headers !== 'object' || Object.keys(headers).length === 0) {
      el.innerHTML = '<div class="empty"><span>无响应头</span></div>';
      return;
    }
    var rows = '';
    var keys = Object.keys(headers).sort();
    for (var i = 0; i < keys.length; i++) {
      rows += '<tr><td style="width:35%;font-weight:500;color:var(--text-secondary)">' +
        this._esc(keys[i]) + '</td><td>' + this._esc(String(headers[keys[i]])) + '</td></tr>';
    }
    el.innerHTML = '<table class="resp-hdr-tbl"><thead><tr><th>Header</th><th>Value</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  _renderRespTiming(resp) {
    var el = this._$('AT_rtiming');
    if (!resp) {
      el.innerHTML = '<div class="empty"><span>发送请求后查看各阶段耗时</span></div>';
      return;
    }
    var n = function (x) { var v = Number(x); return isNaN(v) ? 0 : v; };
    var rows = [
      { k: 'dns_ms', lab: 'DNS 解析', sub: '域名 → IP' },
      { k: 'tcp_ms', lab: 'TCP 连接', sub: '不含 DNS，仅三次握手等' },
      { k: 'tls_ms', lab: 'TLS 握手', sub: 'HTTPS；http:// 时为 0' },
      { k: 'send_ms', lab: '发送与准备', sub: '上传请求体、至即将接收响应' },
      { k: 'waiting_ms', lab: '等待首字节（TTFB）', sub: '服务端处理 + RTT 等，排障重点' },
      { k: 'download_ms', lab: '下载正文', sub: '首字节之后拉取 Body' }
    ];
    var vals = {};
    var sum = 0;
    for (var i = 0; i < rows.length; i++) {
      var ms = n(resp[rows[i].k]);
      vals[rows[i].k] = ms;
      sum += ms;
    }
    var total = n(resp.time_ms);
    if (total <= 0 && sum <= 0) {
      el.innerHTML = '<div class="empty"><span>暂无耗时数据</span></div>';
      return;
    }
    var base = total > 0 ? total : sum;
    var hint = '<p class="at-time-hint">与 <strong>libcurl</strong> 计时一致，可与浏览器 Network、<code>curl -w</code> 对照。含<strong>重定向</strong>时为最后一次请求的各阶段。</p>';
    var html = hint + '<ul class="at-time-ph">';
    for (var j = 0; j < rows.length; j++) {
      var r = rows[j];
      var ms = vals[r.k];
      var pct = base > 0 ? Math.round((ms / base) * 1000) / 10 : 0;
      var w = base > 0 ? Math.min(100, (ms / base) * 100) : 0;
      html += '<li><span class="lbl">' + r.lab + '<small>' + r.sub + '</small></span>';
      html += '<span class="bar"><i style="width:' + w + '%"></i></span>';
      html += '<span class="pct">' + pct + '%</span><span class="ms">' + ms + ' ms</span></li>';
    }
    html += '<li><span class="lbl">总计</span><span class="bar"></span><span class="pct"></span><span class="ms">' + (total > 0 ? total : sum) + ' ms</span></li>';
    html += '</ul>';
    el.innerHTML = html;
  }

  /* =============================================================
     HTML + CSS
     ============================================================= */
  _html() {
    return `
<style>
/* --- 最外层：横向两栏 --- */
.at{display:flex;flex-direction:row;flex:1 1 0;min-height:0;border:1px solid var(--border-color);border-radius:8px;overflow:hidden;font-size:12px;background:var(--bg-secondary)}

/* --- 左侧边栏 --- */
.at-side{flex:0 0 200px;display:flex;flex-direction:column;min-height:0;background:var(--bg-tertiary);border-right:1px solid var(--border-color)}
.at-side-hd{display:flex;align-items:center;justify-content:space-between;padding:6px 8px;border-bottom:1px solid var(--border-color);flex-shrink:0}
.at-side-hd span{font-size:11px;font-weight:600;color:var(--text-primary)}
.at-side-hd .s-acts{display:flex;gap:3px}
.s-btn{width:22px;height:22px;border:none;border-radius:4px;background:transparent;color:var(--text-secondary);cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:11px;transition:background .15s}
.s-btn:hover{background:var(--accent-primary);color:#fff}
.at-tree{flex:1 1 0;min-height:0;overflow-y:auto;padding:4px}
.grp-hd{display:flex;align-items:center;gap:4px;padding:3px 6px;border-radius:4px;cursor:pointer;font-size:11px;font-weight:500;color:var(--text-primary);transition:background .12s;user-select:none}
.grp-hd:hover{background:var(--bg-hover)}
.grp-ic{font-size:7px;transition:transform .15s;flex-shrink:0}
.grp-hd.open .grp-ic{transform:rotate(90deg)}
.grp-nm{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.grp-cnt{font-size:9px;color:var(--text-muted)}
.grp-reqs{display:none;padding-left:12px}
.grp-hd.open+.grp-reqs{display:block}
.req-it{display:flex;align-items:center;gap:4px;padding:3px 6px;border-radius:4px;cursor:pointer;margin:1px 0;transition:background .12s}
.req-it:hover{background:var(--bg-hover)}
.req-it.sel{background:var(--accent-light)}
.req-mt{font-size:8px;font-weight:700;padding:1px 4px;border-radius:2px;min-width:30px;text-align:center;color:#fff}
.mt-get{background:#61affe}.mt-post{background:#49cc90}.mt-put{background:#fca130}.mt-delete{background:#f93e3e}.mt-patch{background:#50e3c2;color:#333}.mt-head,.mt-options{background:#9012fe}
.req-nm{flex:1;font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-secondary)}

/* --- 右侧主区 --- */
.at-main{flex:1 1 0;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}

/* URL 栏 */
.at-url{display:flex;gap:5px;padding:6px 8px;border-bottom:1px solid var(--border-color);flex-shrink:0;background:var(--bg-secondary)}
.at-url select{width:76px;padding:4px 6px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-tertiary);color:var(--text-primary);font-size:11px;font-weight:600}
.at-url input{flex:1;padding:4px 8px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-tertiary);color:var(--text-primary);font-size:11px;font-family:var(--font-mono)}
.at-url input:focus{outline:none;border-color:var(--accent-primary)}
.at-url button{padding:4px 12px;border:none;border-radius:4px;font-size:11px;font-weight:500;cursor:pointer;transition:background .15s}
.btn-send{background:var(--accent-primary);color:#fff}
.btn-send:hover{background:var(--accent-secondary)}
.btn-send:disabled{opacity:.5;cursor:not-allowed}
.btn-save{background:var(--bg-tertiary);color:var(--text-secondary);border:1px solid var(--border-color)!important}
.btn-save:hover{border-color:var(--accent-primary)!important;color:var(--accent-primary)}

/* 请求标签栏 */
.at-tabs{display:flex;border-bottom:1px solid var(--border-color);flex-shrink:0;background:var(--bg-secondary)}
.at-tab{padding:5px 10px;font-size:11px;color:var(--text-secondary);background:transparent;border:none;border-bottom:2px solid transparent;cursor:pointer;transition:color .12s,border-color .12s}
.at-tab:hover{color:var(--text-primary);background:var(--bg-tertiary)}
.at-tab.on{color:var(--accent-primary);border-bottom-color:var(--accent-primary)}

/* 上下分割：请求编辑 + 响应 */
.at-split{flex:1 1 0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.at-req{flex:1 1 0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.at-pane{flex:1 1 0;min-height:0;overflow-y:auto;padding:8px;display:none}
.at-pane.on{display:block}

/* 响应区 */
.at-resp{flex:0 0 auto;height:40%;min-height:120px;max-height:55%;display:flex;flex-direction:column;overflow:hidden;border-top:1px solid var(--border-color);background:var(--bg-tertiary)}
.at-resp-hd{display:flex;align-items:center;gap:10px;padding:4px 8px;border-bottom:1px solid var(--border-color);flex-shrink:0;font-size:11px}
.at-resp-hd .st-ok{color:#49cc90}.at-resp-hd .st-re{color:#fca130}.at-resp-hd .st-err{color:#f93e3e}
.at-resp-hd .muted{font-size:10px;color:var(--text-muted)}
.at-resp-tabs{display:flex;border-bottom:1px solid var(--border-color);flex-shrink:0;background:var(--bg-tertiary)}
.at-resp-body{flex:1 1 0;min-height:0;overflow:auto;padding:8px}
.at-resp-body pre{margin:0;font-family:var(--font-mono);font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-all}
.resp-hdr-tbl{width:100%;border-collapse:collapse;font-size:11px}
.resp-hdr-tbl th{text-align:left;padding:5px 8px;font-weight:600;color:var(--text-muted);background:var(--bg-secondary);border-bottom:1px solid var(--border-color)}
.resp-hdr-tbl td{padding:4px 8px;border-bottom:1px solid var(--border-light);word-break:break-all;font-family:var(--font-mono);font-size:11px}
.resp-hdr-tbl tr:hover{background:var(--bg-secondary)}
.at-time-hint{margin:0 0 10px;font-size:10px;color:var(--text-muted);line-height:1.45}
.at-time-hint strong{color:var(--text-secondary);font-weight:600}
.at-time-hint code{font-size:9px;background:var(--bg-tertiary);padding:1px 4px;border-radius:3px;font-family:var(--font-mono)}
.at-time-ph{margin:0;padding:0;list-style:none;font-size:11px}
.at-time-ph li{display:flex;align-items:center;gap:10px;padding:5px 0;border-bottom:1px solid var(--border-light)}
.at-time-ph li:last-child{border-bottom:none;font-weight:600;padding-top:8px;margin-top:4px;border-top:1px solid var(--border-color)}
.at-time-ph .lbl{flex:0 0 min(46%,152px);color:var(--text-secondary);line-height:1.35}
.at-time-ph .lbl small{display:block;font-size:10px;color:var(--text-muted);font-weight:400;margin-top:2px}
.at-time-ph .bar{flex:1 1 auto;height:8px;background:var(--bg-secondary);border-radius:4px;overflow:hidden;min-width:40px}
.at-time-ph .bar>i{display:block;height:100%;background:var(--accent-primary);border-radius:4px;opacity:.92}
.at-time-ph li:last-child .bar,.at-time-ph li:last-child .pct{display:none}
.at-time-ph li:last-child .lbl{flex:1 1 auto}
.at-time-ph .ms{flex:0 0 72px;text-align:right;font-family:var(--font-mono);color:var(--text-primary)}
.at-time-ph .pct{flex:0 0 42px;text-align:right;font-size:10px;color:var(--text-muted)}
.jk{color:#92278f}.js{color:#3ab54a}.jn{color:#2aa198}.jb{color:#f9826c}.jl{color:#999}

/* 键值对表格 */
.kv{width:100%;border-collapse:collapse}
.kv th{text-align:left;padding:3px 6px;font-size:10px;font-weight:500;color:var(--text-muted);background:var(--bg-tertiary);border-bottom:1px solid var(--border-color)}
.kv td{padding:2px 4px;border-bottom:1px solid var(--border-light)}
.kv input[type=text],.kv textarea{width:100%;padding:3px 5px;border:1px solid var(--border-color);border-radius:3px;background:var(--bg-secondary);color:var(--text-primary);font-size:11px}
.kv input[type=text]:focus,.kv textarea:focus{outline:none;border-color:var(--accent-primary)}
.kv input[type=checkbox]{width:13px;height:13px;cursor:pointer}
.kv textarea{min-height:100px;resize:vertical;font-family:var(--font-mono)}
.kv-add{padding:2px 8px;font-size:10px;color:var(--text-secondary);background:transparent;border:1px dashed var(--border-color);border-radius:3px;cursor:pointer;margin-top:4px;transition:border-color .15s,color .15s}
.kv-add:hover{border-color:var(--accent-primary);color:var(--accent-primary)}
.kv-del{width:18px;height:18px;border:none;background:transparent;color:var(--text-muted);cursor:pointer;font-size:11px;border-radius:2px}
.kv-del:hover{color:var(--error-color);background:var(--error-bg)}

/* Auth */
.af{padding:6px 0}
.af label{display:block;margin-bottom:3px;font-size:10px;color:var(--text-secondary)}
.af input{width:100%;padding:4px 6px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-secondary);color:var(--text-primary);font-size:11px}

/* 脚本 */
.sc-wrap{display:flex;flex-direction:column;flex:1 1 0;min-height:0;overflow:hidden}
.sc-bar{display:flex;align-items:center;justify-content:space-between;padding:3px 8px;background:var(--bg-tertiary);border-bottom:1px solid var(--border-color);flex-shrink:0;font-size:10px;font-weight:500;color:var(--text-primary)}
.sc-ta{flex:1 1 0;min-height:50px;padding:6px;border:none;background:var(--bg-secondary);color:var(--text-primary);font-family:var(--font-mono);font-size:11px;line-height:1.4;resize:none;overflow-y:auto}
.sc-ta:focus{outline:none}
.sc-out{flex:0 0 auto;max-height:70px;overflow:auto;padding:6px;background:var(--bg-secondary);border-top:1px solid var(--border-color);font-family:var(--font-mono);font-size:10px}

/* 设置 */
.st-row{display:flex;align-items:center;justify-content:space-between;padding:5px 0;border-bottom:1px solid var(--border-light)}
.st-row label{font-size:11px;color:var(--text-secondary)}
.st-row input[type=number],.st-row input[type=text]{width:130px;padding:3px 6px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-secondary);color:var(--text-primary);font-size:11px}

/* 空状态 */
.empty{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:var(--text-muted);font-size:11px;gap:6px}
.empty-ic{font-size:28px;opacity:.4}

/* 弹窗 */
.at-mask{position:fixed;inset:0;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;z-index:2500}
.at-dlg{background:var(--bg-secondary);border-radius:8px;padding:14px;min-width:260px;max-width:340px;box-shadow:0 8px 30px rgba(0,0,0,.2)}
.at-dlg h3{font-size:13px;font-weight:600;color:var(--text-primary);margin-bottom:10px}
.at-dlg input,.at-dlg select{width:100%;padding:5px 8px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-tertiary);color:var(--text-primary);font-size:11px;margin-bottom:8px}
.at-dlg input:focus{outline:none;border-color:var(--accent-primary)}
.at-dlg-ft{display:flex;justify-content:flex-end;gap:6px}
.at-dlg-ft button{padding:5px 12px;border-radius:4px;font-size:11px;cursor:pointer;transition:background-color .15s,opacity .15s}
.dlg-cancel{background:var(--bg-tertiary);border:1px solid var(--border-color);color:var(--text-secondary)}
.dlg-ok{background:var(--accent-primary);border:none;color:#fff}
.dlg-ok:hover{background:var(--accent-secondary)}

/* 右键菜单 */
.at-ctx{position:fixed;background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:5px;padding:3px 0;min-width:100px;box-shadow:0 4px 14px rgba(0,0,0,.15);z-index:3000}
.at-ctx-item{padding:4px 12px;font-size:11px;color:var(--text-secondary);cursor:pointer;transition:background .1s}
.at-ctx-item:hover{background:var(--bg-tertiary);color:var(--text-primary)}
.at-ctx-item.dng:hover{background:var(--error-bg);color:var(--error-color)}
.at-ctx-div{height:1px;background:var(--border-color);margin:2px 0}

/* 小屏 */
@media(max-width:680px){
  .at{flex-direction:column}
  .at-side{flex:0 0 auto;width:100%;max-height:140px;border-right:none;border-bottom:1px solid var(--border-color)}
}
</style>

<div class="at" id="AT">
  <!-- 左侧边栏 -->
  <div class="at-side">
    <div class="at-side-hd">
      <span>接口列表</span>
      <div class="s-acts">
        <button class="s-btn" onclick="AT.newGroup()" title="新建分组">📁</button>
        <button class="s-btn" onclick="AT.newReq()" title="新建请求">＋</button>
      </div>
    </div>
    <div class="at-tree" id="AT_tree"></div>
  </div>

  <!-- 右侧主区 -->
  <div class="at-main">
    <div class="at-url">
      <select id="AT_method">
        <option>GET</option><option>POST</option><option>PUT</option>
        <option>DELETE</option><option>PATCH</option><option>HEAD</option><option>OPTIONS</option>
      </select>
      <input type="text" id="AT_url" placeholder="https://api.example.com/users">
      <button class="btn-save" onclick="AT.saveCur()">💾</button>
      <button class="btn-send" id="AT_send" onclick="AT.send()">发送</button>
    </div>

    <div class="at-tabs" id="AT_tabbar">
      <button class="at-tab on" data-t="params">Params</button>
      <button class="at-tab" data-t="headers">Headers</button>
      <button class="at-tab" data-t="body">Body</button>
      <button class="at-tab" data-t="auth">Auth</button>
      <button class="at-tab" data-t="script">脚本</button>
      <button class="at-tab" data-t="settings">设置</button>
    </div>

    <div class="at-split">
      <!-- 请求编辑区 -->
      <div class="at-req">
        <div class="at-pane on" id="AT_p_params"></div>
        <div class="at-pane" id="AT_p_headers"></div>
        <div class="at-pane" id="AT_p_body"></div>
        <div class="at-pane" id="AT_p_auth"></div>
        <div class="at-pane" id="AT_p_script" style="padding:0;display:none;flex-direction:column"></div>
        <div class="at-pane" id="AT_p_settings"></div>
      </div>

      <!-- 响应区 -->
      <div class="at-resp">
        <div class="at-resp-hd">
          <span id="AT_st">等待请求...</span>
          <span class="muted" id="AT_time"></span>
          <span class="muted" id="AT_size"></span>
        </div>
        <div class="at-resp-tabs" id="AT_rtabbar">
          <button class="at-tab on" data-t="rbody">Body</button>
          <button class="at-tab" data-t="rheaders">Headers</button>
          <button class="at-tab" data-t="rtiming">耗时</button>
        </div>
        <div class="at-resp-body" id="AT_rbody">
          <div class="empty"><span class="empty-ic">📡</span><span>发送请求后查看响应</span></div>
        </div>
        <div class="at-resp-body" id="AT_rheaders" style="display:none"></div>
        <div class="at-resp-body" id="AT_rtiming" style="display:none"><div class="empty"><span>发送请求后查看各阶段耗时</span></div></div>
      </div>
    </div>
  </div>
</div>`;
  }

  /* =============================================================
     Init / Destroy
     ============================================================= */
  _init() {
    var self = this;
    this._resetReq();
    this._renderPanes();
    this._loadGroups();

    this._$('AT_tabbar').addEventListener('click', function(e) {
      var b = e.target.closest('.at-tab'); if (!b) return;
      self._$('AT_tabbar').querySelectorAll('.at-tab').forEach(function(t){t.classList.remove('on')});
      b.classList.add('on');
      var name = b.getAttribute('data-t');
      document.querySelectorAll('.at-pane').forEach(function(p){
        p.classList.remove('on');
        p.style.display = 'none';
      });
      var pane = self._$('AT_p_'+name);
      if (pane) {
        pane.classList.add('on');
        pane.style.display = (name === 'script') ? 'flex' : 'block';
      }
    });

    this._$('AT_rtabbar').addEventListener('click', function(e) {
      var b = e.target.closest('.at-tab'); if (!b) return;
      var tab = b.getAttribute('data-t');
      self._$('AT_rtabbar').querySelectorAll('.at-tab').forEach(function(t){t.classList.remove('on')});
      b.classList.add('on');
      self._$('AT_rbody').style.display = (tab === 'rbody') ? '' : 'none';
      self._$('AT_rheaders').style.display = (tab === 'rheaders') ? '' : 'none';
      self._$('AT_rtiming').style.display = (tab === 'rtiming') ? '' : 'none';
    });

    this._$('AT_url').addEventListener('input', function() { self._parseUrlParams(); });
  }

  _destroy() { this.groups = []; this.req = null; this.lastResp = null; }

  _resetReq() {
    this.req = {
      id: null, name: '未命名请求', method: 'GET', url: '',
      params: [{ key:'', value:'', desc:'', on:true }],
      headers: [{ key:'Content-Type', value:'application/json', on:true },{ key:'Accept', value:'*/*', on:true }],
      bodyType: 'none', body: '', formData: [{ key:'', value:'', on:true }],
      authType: 'none', auth: {},
      preScript: '', postScript: '',
      timeout: 30000, followRedirects: true, maxRedirects: 5
    };
  }

  /* =============================================================
     Pane rendering
     ============================================================= */
  _renderPanes() { this._rParams(); this._rHeaders(); this._rBody(); this._rAuth(); this._rScript(); this._rSettings(); }

  _kvTable(rows, cols, opts) {
    var h = '<table class="kv"><thead><tr>';
    h += '<th style="width:24px"></th>';
    cols.forEach(function(c){ h += '<th' + (c.w ? ' style="width:'+c.w+'"' : '') + '>' + c.label + '</th>'; });
    h += '<th style="width:28px"></th></tr></thead><tbody>';
    rows.forEach(function(r, i) {
      h += '<tr>';
      h += '<td><input type="checkbox"' + (r.on ? ' checked' : '') + ' data-i="'+i+'" data-a="toggle"></td>';
      cols.forEach(function(c) {
        h += '<td><input type="text" value="' + (r[c.key]||'').replace(/"/g,'&quot;') + '" data-i="'+i+'" data-k="'+c.key+'" data-a="edit" placeholder="'+c.ph+'"></td>';
      });
      h += '<td><button class="kv-del" data-i="'+i+'" data-a="del">×</button></td></tr>';
    });
    h += '</tbody></table><button class="kv-add" data-a="add">＋ 添加</button>';
    return h;
  }

  _bindKv(el, arr, rerender) {
    var self = this;
    el.addEventListener('click', function(e) {
      var t = e.target;
      if (t.getAttribute('data-a') === 'del') { arr.splice(+t.getAttribute('data-i'),1); rerender(); }
      if (t.getAttribute('data-a') === 'add') { arr.push({key:'',value:'',desc:'',on:true}); rerender(); }
    });
    el.addEventListener('change', function(e) {
      var t = e.target, i = +t.getAttribute('data-i');
      if (t.getAttribute('data-a') === 'toggle') arr[i].on = t.checked;
      if (t.getAttribute('data-a') === 'edit') arr[i][t.getAttribute('data-k')] = t.value;
    });
  }

  _rParams() {
    var self = this, el = this._$('AT_p_params');
    function render() {
      el.innerHTML = self._kvTable(self.req.params,
        [{key:'key',label:'参数名',ph:'key',w:'100px'},{key:'value',label:'参数值',ph:'value'},{key:'desc',label:'描述',ph:'desc',w:'80px'}],{});
    }
    render();
    this._bindKv(el, this.req.params, render);
  }

  _rHeaders() {
    var self = this, el = this._$('AT_p_headers');
    function render() {
      el.innerHTML = self._kvTable(self.req.headers,
        [{key:'key',label:'Header名',ph:'name',w:'120px'},{key:'value',label:'Header值',ph:'value'}],{});
    }
    render();
    this._bindKv(el, this.req.headers, render);
  }

  _rBody() {
    var self = this, el = this._$('AT_p_body');
    function render() {
      var bt = self.req.bodyType;
      var h = '<select id="AT_btype" style="padding:4px 8px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-secondary);color:var(--text-primary);font-size:11px;margin-bottom:8px">';
      ['none','json','form-data','x-www-form-urlencoded','raw'].forEach(function(v) {
        h += '<option value="'+v+'"'+(v===bt?' selected':'')+'>'+({none:'无 Body',json:'JSON','form-data':'Form-Data','x-www-form-urlencoded':'x-www-form-urlencoded',raw:'Raw'}[v])+'</option>';
      });
      h += '</select>';
      if (bt === 'none') {
        h += '<div style="color:var(--text-muted);text-align:center;padding:16px;font-size:11px">该请求没有 Body</div>';
      } else if (bt === 'json' || bt === 'raw') {
        h += '<textarea id="AT_bodyTa" class="kv" style="width:100%;min-height:120px;resize:vertical;padding:6px;font-family:var(--font-mono);font-size:11px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-secondary);color:var(--text-primary)" placeholder="'+(bt==='json'?'{\\"key\\": \\"value\\"}':'content')+'">'+ self._esc(self.req.body) +'</textarea>';
        if (bt === 'json') h += '<button class="kv-add" onclick="AT.fmtJson()" style="margin-top:4px">格式化 JSON</button>';
      } else {
        h += self._kvTable(self.req.formData,
          [{key:'key',label:'字段名',ph:'key',w:'100px'},{key:'value',label:'字段值',ph:'value'}],{});
      }
      el.innerHTML = h;
      self._$('AT_btype').addEventListener('change', function(){ self.req.bodyType = this.value; render(); });
      if (bt === 'form-data' || bt === 'x-www-form-urlencoded') {
        self._bindKv(el, self.req.formData, render);
      }
    }
    render();
  }

  _rAuth() {
    var self = this, el = this._$('AT_p_auth');
    function render() {
      var at = self.req.authType, a = self.req.auth;
      var h = '<select id="AT_atype" style="padding:4px 8px;border:1px solid var(--border-color);border-radius:4px;background:var(--bg-secondary);color:var(--text-primary);font-size:11px;margin-bottom:8px">';
      [{v:'none',l:'无认证'},{v:'bearer',l:'Bearer Token'},{v:'basic',l:'Basic Auth'},{v:'api-key',l:'API Key'}].forEach(function(o){
        h += '<option value="'+o.v+'"'+(o.v===at?' selected':'')+'>'+o.l+'</option>';
      });
      h += '</select>';
      if (at==='bearer') h += '<div class="af"><label>Token</label><input type="text" id="AT_authBearer" value="'+self._esc(a.bearer||'')+'" placeholder="Bearer Token"></div>';
      else if (at==='basic') h += '<div class="af"><label>用户名</label><input type="text" id="AT_authUser" value="'+self._esc(a.user||'')+'"></div><div class="af"><label>密码</label><input type="password" id="AT_authPass" value="'+self._esc(a.pass||'')+'"></div>';
      else if (at==='api-key') h += '<div class="af"><label>Header 名</label><input type="text" id="AT_authKN" value="'+self._esc(a.kn||'X-API-Key')+'"></div><div class="af"><label>Value</label><input type="text" id="AT_authKV" value="'+self._esc(a.kv||'')+'"></div>';
      else h += '<div style="color:var(--text-muted);text-align:center;padding:16px;font-size:11px">该请求不需要认证</div>';
      el.innerHTML = h;
      self._$('AT_atype').addEventListener('change', function(){ self.req.authType = this.value; render(); });
    }
    render();
  }

  _rScript() {
    var el = this._$('AT_p_script');
    el.innerHTML =
      '<div class="sc-wrap">' +
        '<div class="sc-bar">前置脚本</div>' +
        '<textarea class="sc-ta" id="AT_pre" placeholder="// request, environment"></textarea>' +
        '<div class="sc-bar">后置脚本 <button class="s-btn" onclick="AT.runPost()" title="运行">▶</button></div>' +
        '<textarea class="sc-ta" id="AT_post" placeholder="// response, environment"></textarea>' +
        '<div class="sc-bar">输出 <button class="s-btn" onclick="AT._$(\'AT_sout\').textContent=\'...\'" title="清空">×</button></div>' +
        '<div class="sc-out" id="AT_sout">...</div>' +
      '</div>';
  }

  _rSettings() {
    var r = this.req;
    this._$('AT_p_settings').innerHTML =
      '<div class="st-row"><label>超时时间(ms)</label><input type="number" id="AT_stT" value="'+r.timeout+'"></div>' +
      '<div class="st-row"><label>跟随重定向</label><input type="checkbox" id="AT_stR"'+(r.followRedirects?' checked':'')+'></div>' +
      '<div class="st-row"><label>最大重定向次数</label><input type="number" id="AT_stM" value="'+r.maxRedirects+'"></div>' +
      '<div class="st-row"><label>请求名称</label><input type="text" id="AT_stN" value="'+this._esc(r.name)+'" placeholder="名称"></div>';
  }

  /* =============================================================
     URL → Params 同步
     ============================================================= */
  _parseUrlParams() {
    try {
      var u = new URL(this._$('AT_url').value), arr = [];
      u.searchParams.forEach(function(v,k){ arr.push({key:k,value:v,desc:'',on:true}); });
      if (arr.length) { this.req.params = arr; this._rParams(); }
    } catch(e){}
  }

  /* =============================================================
     Send request
     ============================================================= */
  static async send() {
    var T = ToolsRegistry.getTool('api-test'), btn = T._$('AT_send');
    var method = T._$('AT_method').value, url = T._$('AT_url').value;
    if (!url) { alert('请输入请求 URL'); return; }
    btn.disabled = true; btn.textContent = '...';
    T.req.method = method; T.req.url = url;

    T._collectAuth();
    try { T._runPre(); } catch(e){ console.warn('前置脚本错误',e); }

    var headers = {};
    T.req.headers.forEach(function(h){ if (h.on && h.key) headers[h.key] = h.value; });

    var at = T.req.authType, a = T.req.auth;
    if (at==='bearer' && a.bearer) headers['Authorization'] = 'Bearer '+a.bearer;
    else if (at==='basic') headers['Authorization'] = 'Basic '+btoa((a.user||'')+':'+(a.pass||''));
    else if (at==='api-key' && a.kv) headers[a.kn||'X-API-Key'] = a.kv;

    var qs = new URLSearchParams();
    T.req.params.forEach(function(p){ if (p.on && p.key) qs.append(p.key, p.value); });

    var body = null;
    if (['POST','PUT','PATCH'].includes(method)) {
      var bt = T.req.bodyType;
      if (bt==='json'||bt==='raw') { var ta = T._$('AT_bodyTa'); body = ta ? ta.value : ''; }
      else if (bt==='x-www-form-urlencoded') {
        var fp = new URLSearchParams();
        (T.req.formData||[]).forEach(function(f){ if (f.on && f.key) fp.append(f.key,f.value); });
        body = fp.toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded';
      } else if (bt==='form-data') {
        body = JSON.stringify(Object.fromEntries((T.req.formData||[]).filter(function(f){return f.on&&f.key}).map(function(f){return [f.key,f.value]})));
      }
    }

    try {
      var reqUrl = qs.toString() ? url+(url.includes('?')?'&':'?')+qs.toString() : url;
      var invoke = getTauriApi().invoke;
      var resp = await invoke('send_http_request', { request: { url:reqUrl, method:method, headers:headers, body:body, timeout:T.req.timeout } });

      var rb = resp.body, pretty = null, isJson = false;
      try { pretty = T._fmtJson(JSON.parse(rb)); isJson = true; } catch(e){}

      var sc = resp.status < 300 ? 'st-ok' : resp.status < 400 ? 'st-re' : 'st-err';
      T._$('AT_st').innerHTML = '<span class="'+sc+'">'+resp.status+' '+resp.status_text+'</span>';
      T._$('AT_time').textContent = resp.time_ms + 'ms';
      T._$('AT_size').textContent = T._bytes(rb.length);
      if (isJson) {
        T._$('AT_rbody').innerHTML = '<pre>'+pretty+'</pre>';
      } else {
        var pre = document.createElement('pre');
        pre.textContent = rb;
        T._$('AT_rbody').innerHTML = '';
        T._$('AT_rbody').appendChild(pre);
      }

      T.lastResp = {
        status: resp.status, statusText: resp.status_text, headers: resp.headers, body: rb, time: resp.time_ms,
        timing: {
          dns_ms: resp.dns_ms, tcp_ms: resp.tcp_ms, tls_ms: resp.tls_ms,
          send_ms: resp.send_ms, waiting_ms: resp.waiting_ms, download_ms: resp.download_ms,
          total_ms: resp.time_ms
        }
      };
      T._renderRespHeaders(resp.headers);
      T._renderRespTiming(resp);
      var hdrCount = resp.headers ? Object.keys(resp.headers).length : 0;
      var hdrBtn = T._$('AT_rtabbar').querySelector('[data-t="rheaders"]');
      if (hdrBtn) hdrBtn.textContent = 'Headers' + (hdrCount ? ' (' + hdrCount + ')' : '');
      try { T._runPost(); } catch(e){ console.warn('后置脚本错误',e); }
    } catch(err) {
      T._$('AT_st').innerHTML = '<span class="st-err">请求失败</span>';
      T._$('AT_time').textContent = '';
      T._$('AT_rbody').innerHTML = '<pre style="color:var(--error-color)">'+T._esc(err.message||String(err))+'</pre>';
      T._$('AT_rheaders').innerHTML = '';
      T._renderRespTiming(null);
      var hdrBtn = T._$('AT_rtabbar').querySelector('[data-t="rheaders"]');
      if (hdrBtn) hdrBtn.textContent = 'Headers';
    }
    btn.disabled = false; btn.textContent = '发送';
  }

  _collectAuth() {
    var at = this.req.authType, a = {};
    if (at==='bearer') a.bearer = (this._$('AT_authBearer')||{}).value||'';
    else if (at==='basic') { a.user = (this._$('AT_authUser')||{}).value||''; a.pass = (this._$('AT_authPass')||{}).value||''; }
    else if (at==='api-key') { a.kn = (this._$('AT_authKN')||{}).value||'X-API-Key'; a.kv = (this._$('AT_authKV')||{}).value||''; }
    this.req.auth = a;
  }

  /* ---------- JSON 高亮 ---------- */
  _fmtJson(v, d) {
    if (d === undefined) d = 0;
    var sp = '  '.repeat(d);
    if (v === null) return '<span class="jl">null</span>';
    if (typeof v === 'boolean') return '<span class="jb">'+v+'</span>';
    if (typeof v === 'number') return '<span class="jn">'+v+'</span>';
    if (typeof v === 'string') return '<span class="js">"'+this._esc(v)+'"</span>';
    var self = this;
    if (Array.isArray(v)) {
      if (!v.length) return '[]';
      return '[\n'+v.map(function(item){return sp+'  '+self._fmtJson(item,d+1)}).join(',\n')+'\n'+sp+']';
    }
    var ks = Object.keys(v);
    if (!ks.length) return '{}';
    return '{\n'+ks.map(function(k){return sp+'  <span class="jk">"'+self._esc(k)+'"</span>: '+self._fmtJson(v[k],d+1)}).join(',\n')+'\n'+sp+'}';
  }

  /* ---------- 脚本 ---------- */
  _runPre() {
    var s = (this._$('AT_pre')||{}).value; if (!s) return;
    new Function('request','environment',s)({method:this.req.method,url:this.req.url,headers:this.req.headers},{});
  }
  _runPost() { return ApiTestTool.runPost(); }
  static runPost() {
    var T = ToolsRegistry.getTool('api-test');
    var s = (T._$('AT_post')||{}).value; if (!s || !T.lastResp) return;
    var logs = [], orig = console.log;
    console.log = function(){logs.push(Array.prototype.slice.call(arguments).map(function(a){return typeof a==='object'?JSON.stringify(a,null,2):String(a)}).join(' '))};
    try {
      var resp = { status:T.lastResp.status, headers:T.lastResp.headers, body:T.lastResp.body, json:function(){try{return JSON.parse(T.lastResp.body)}catch(e){return null}}, time:T.lastResp.time, timing:T.lastResp.timing||null };
      new Function('response','environment','console',s)(resp,{},console);
      T._$('AT_sout').textContent = logs.join('\n') || '完成';
    } catch(e) { T._$('AT_sout').innerHTML = '<span style="color:var(--error-color)">错误: '+T._esc(e.message)+'</span>'; }
    finally { console.log = orig; }
  }

  static fmtJson() {
    var ta = document.getElementById('AT_bodyTa'); if (!ta) return;
    try { ta.value = JSON.stringify(JSON.parse(ta.value),null,2); } catch(e){ alert('JSON 格式不正确'); }
  }

  /* =============================================================
     Groups / Requests management
     ============================================================= */
  async _loadGroups() {
    try {
      var data = await getTauriApi().invoke('load_api_test_data',{key:'groups'});
      this.groups = data || [];
    } catch(e) {
      var s = localStorage.getItem('apiTestGroups');
      this.groups = s ? JSON.parse(s) : [];
    }
    this._rTree();
  }
  async _saveGroups() {
    try { await getTauriApi().invoke('save_api_test_data',{key:'groups',data:this.groups}); }
    catch(e) { localStorage.setItem('apiTestGroups',JSON.stringify(this.groups)); }
  }

  _rTree() {
    var self = this, el = this._$('AT_tree'); if (!el) return;
    el.innerHTML = this.groups.map(function(g){
      return '<div class="grp-hd" data-gid="'+g.id+'"><span class="grp-ic">▶</span><span class="grp-nm">'+self._esc(g.name)+'</span><span class="grp-cnt">'+g.requests.length+'</span></div>' +
        '<div class="grp-reqs" data-gid="'+g.id+'">'+g.requests.map(function(r){
          return '<div class="req-it" data-rid="'+r.id+'"><span class="req-mt mt-'+r.method.toLowerCase()+'">'+r.method+'</span><span class="req-nm">'+self._esc(r.name)+'</span></div>';
        }).join('')+'</div>';
    }).join('');

    el.addEventListener('click', function(e) {
      var hd = e.target.closest('.grp-hd');
      if (hd) { hd.classList.toggle('open'); return; }
      var ri = e.target.closest('.req-it');
      if (ri) { self._selReq(ri.getAttribute('data-rid')); }
    });
    el.addEventListener('contextmenu', function(e) {
      var hd = e.target.closest('.grp-hd');
      if (hd) { e.preventDefault(); self._ctxGroup(e, hd.getAttribute('data-gid')); return; }
      var ri = e.target.closest('.req-it');
      if (ri) { e.preventDefault(); self._ctxReq(e, ri.getAttribute('data-rid')); }
    });
  }

  _selReq(rid) {
    var self = this;
    this.groups.forEach(function(g){
      g.requests.forEach(function(r){
        if (r.id === rid) self._loadReq(r);
      });
    });
    document.querySelectorAll('.req-it').forEach(function(el){ el.classList.toggle('sel', el.getAttribute('data-rid')===rid); });
  }

  _loadReq(r) {
    this.req = JSON.parse(JSON.stringify(r));
    this._$('AT_method').value = r.method;
    this._$('AT_url').value = r.url;
    if (!this.req.formData) this.req.formData = [{key:'',value:'',on:true}];
    this._renderPanes();
  }

  /* 弹窗辅助 */
  _dlg(title, fields, onOk) {
    var mask = document.createElement('div'); mask.className = 'at-mask';
    var h = '<div class="at-dlg"><h3>'+title+'</h3>';
    fields.forEach(function(f){
      if (f.type === 'select') {
        h += '<select id="'+f.id+'">'+f.opts.map(function(o){return '<option value="'+o.v+'">'+o.l+'</option>'}).join('')+'</select>';
      } else {
        h += '<input type="text" id="'+f.id+'" placeholder="'+f.ph+'"'+(f.val?' value="'+f.val+'"':'')+'>';
      }
    });
    h += '<div class="at-dlg-ft"><button class="dlg-cancel" id="_dlgC">取消</button><button class="dlg-ok" id="_dlgO">确定</button></div></div>';
    mask.innerHTML = h;
    document.body.appendChild(mask);
    var first = mask.querySelector('input'); if (first) first.focus();
    mask.querySelector('#_dlgC').onclick = function(){ mask.remove(); };
    mask.querySelector('#_dlgO').onclick = function(){ onOk(mask); };
    mask.addEventListener('click', function(e){ if (e.target === mask) mask.remove(); });
  }

  /* 右键菜单辅助 */
  _ctx(e, items) {
    var old = document.querySelector('.at-ctx'); if (old) old.remove();
    var m = document.createElement('div'); m.className = 'at-ctx';
    m.innerHTML = items.map(function(it){
      if (it === '-') return '<div class="at-ctx-div"></div>';
      return '<div class="at-ctx-item'+(it.dng?' dng':'')+'">'+it.label+'</div>';
    }).join('');
    m.style.left = e.pageX+'px'; m.style.top = e.pageY+'px';
    document.body.appendChild(m);
    var acts = items.filter(function(it){return it !== '-'});
    m.querySelectorAll('.at-ctx-item').forEach(function(el, i){
      el.onclick = function(){ acts[i].fn(); m.remove(); };
    });
    setTimeout(function(){ document.addEventListener('click', function rm(){ m.remove(); document.removeEventListener('click',rm); }); },50);
  }

  /* Group CRUD */
  static newGroup() { var T = ToolsRegistry.getTool('api-test'); T._newGroup(); }
  _newGroup() {
    var self = this;
    this._dlg('新建分组',[{id:'_gn',ph:'分组名称'}], function(mask){
      var n = document.getElementById('_gn').value.trim(); if (!n){alert('请输入名称');return;}
      self.groups.push({id:'g_'+Date.now(),name:n,requests:[]});
      self._saveGroups(); self._rTree(); mask.remove();
    });
  }

  static newReq() { var T = ToolsRegistry.getTool('api-test'); T._newReq(); }
  _newReq() {
    var self = this;
    if (!this.groups.length) { alert('请先创建一个分组'); return; }
    this._dlg('新建请求',[
      {id:'_rn',ph:'请求名称'},
      {id:'_rg',type:'select',opts:this.groups.map(function(g){return {v:g.id,l:g.name}})}
    ], function(mask){
      var n = document.getElementById('_rn').value.trim(), gid = document.getElementById('_rg').value;
      if (!n){alert('请输入名称');return;}
      var r = {id:'r_'+Date.now(),name:n,method:'GET',url:'',params:[{key:'',value:'',desc:'',on:true}],headers:[{key:'Content-Type',value:'application/json',on:true}],bodyType:'none',body:'',formData:[{key:'',value:'',on:true}],authType:'none',auth:{},preScript:'',postScript:'',timeout:30000,followRedirects:true,maxRedirects:5};
      var g = self.groups.find(function(g){return g.id===gid});
      if (g) { g.requests.push(r); self._saveGroups(); self._rTree(); self._loadReq(r); }
      mask.remove();
    });
  }

  static saveCur() { var T = ToolsRegistry.getTool('api-test'); T._saveCur(); }
  _saveCur() {
    if (!this.req.id) { this._newReq(); return; }
    this.req.method = this._$('AT_method').value;
    this.req.url = this._$('AT_url').value;
    this.req.name = (this._$('AT_stN')||{}).value || this.req.name;
    var ta = this._$('AT_bodyTa'); if (ta) this.req.body = ta.value;
    this.req.preScript = (this._$('AT_pre')||{}).value||'';
    this.req.postScript = (this._$('AT_post')||{}).value||'';
    this._collectAuth();
    var self = this, found = false;
    this.groups.forEach(function(g){
      g.requests.forEach(function(r,i){
        if (r.id === self.req.id) { g.requests[i] = JSON.parse(JSON.stringify(self.req)); found = true; }
      });
    });
    if (found) { this._saveGroups(); this._rTree(); }
  }

  _ctxGroup(e, gid) {
    var self = this;
    this._ctx(e, [
      { label:'重命名', fn:function(){
        var g = self.groups.find(function(g){return g.id===gid}); if (!g) return;
        self._dlg('重命名分组',[{id:'_gren',ph:'新名称',val:g.name}],function(mask){
          var n = document.getElementById('_gren').value.trim(); if (!n) return;
          g.name = n; self._saveGroups(); self._rTree(); mask.remove();
        });
      }},
      '-',
      { label:'删除', dng:true, fn:function(){
        self.groups = self.groups.filter(function(g){return g.id!==gid});
        self._saveGroups(); self._rTree();
      }}
    ]);
  }

  _ctxReq(e, rid) {
    var self = this;
    this._ctx(e, [
      { label:'复制', fn:function(){
        self.groups.forEach(function(g){
          var i = g.requests.findIndex(function(r){return r.id===rid});
          if (i!==-1) {
            var c = JSON.parse(JSON.stringify(g.requests[i]));
            c.id = 'r_'+Date.now(); c.name += ' (副本)';
            g.requests.splice(i+1,0,c);
            self._saveGroups(); self._rTree();
          }
        });
      }},
      '-',
      { label:'删除', dng:true, fn:function(){
        self.groups.forEach(function(g){ g.requests = g.requests.filter(function(r){return r.id!==rid}); });
        self._saveGroups(); self._rTree();
      }}
    ]);
  }
}

window.AT = ApiTestTool;
ToolsRegistry.register(new ApiTestTool());
