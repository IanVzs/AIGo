class TextDiffTool extends BaseTool {
  constructor() {
    super({
      id: 'text-diff',
      title: '文本对比',
      description: '左右两列对比两个文本的差异',
      category: '数据处理',
      icon: '🔍',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }

  renderUI() {
    return `
      <style>
        .td-container { display:flex; flex-direction:column; gap:8px; flex:1 1 auto; min-height:0; height:100%; }
        .td-toolbar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
        .td-toolbar .btn { padding:5px 12px; font-size:11px; font-weight:500; border:none; border-radius:4px; cursor:pointer; background:var(--accent-primary); color:white; }
        .td-toolbar .btn-secondary { background:var(--bg-secondary); border:1px solid var(--border-color); color:var(--text-secondary); }
        .td-inputs { display:grid; grid-template-columns:1fr 1fr; gap:8px; flex:0 0 auto; }
        .td-pane { display:flex; flex-direction:column; min-width:0; background:var(--bg-tertiary); border-radius:6px; padding:10px; }
        .td-pane-title { font-size:12px; font-weight:600; color:var(--text-primary); margin-bottom:6px; }
        .td-textarea { width:100%; min-height:140px; padding:8px; font-family:var(--font-mono); font-size:11px; line-height:1.5; border:1px solid var(--border-color); border-radius:4px; background:var(--bg-secondary); color:var(--text-primary); resize:vertical; box-sizing:border-box; }
        .td-result-wrap { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; background:var(--bg-tertiary); border-radius:6px; padding:10px; }
        .td-result-title { font-size:12px; font-weight:600; color:var(--text-primary); margin-bottom:6px; }
        .td-result { flex:1 1 auto; min-height:200px; overflow:auto; border:1px solid var(--border-color); border-radius:4px; background:var(--bg-secondary); }
        .td-row { display:grid; grid-template-columns:44px 1fr 44px 1fr; border-bottom:1px solid var(--border-color); min-height:18px; }
        .td-ln { color:var(--text-muted); text-align:right; padding:2px 6px; user-select:none; font-size:10px; background:var(--bg-tertiary); }
        .td-cell { padding:2px 6px; font-family:var(--font-mono); font-size:11px; line-height:1.5; white-space:pre-wrap; word-break:break-word; }
        .td-added { background:rgba(39,174,96,0.18); }
        .td-removed { background:rgba(215,58,73,0.18); }
        .td-changed { background:rgba(255,193,7,0.14); }
        .td-legend { display:flex; gap:12px; font-size:10px; color:var(--text-secondary); margin-left:auto; }
        .td-legend span { display:inline-flex; align-items:center; gap:4px; }
        .td-dot { width:10px; height:10px; border-radius:2px; display:inline-block; }
        .td-dot.added { background:rgba(39,174,96,0.5); }
        .td-dot.removed { background:rgba(215,58,73,0.5); }
        @media (max-width:860px){ .td-inputs { grid-template-columns:1fr; } .td-row { grid-template-columns:36px 1fr 36px 1fr; } }
      </style>
      <div class="td-container">
        <div class="td-toolbar">
          <button class="btn" onclick="TextDiffTool.compare()">对比</button>
          <button class="btn btn-secondary" onclick="TextDiffTool.clear()">清空</button>
          <div class="td-legend">
            <span><i class="td-dot added"></i>新增</span>
            <span><i class="td-dot removed"></i>删除</span>
          </div>
        </div>
        <div class="td-inputs">
          <div class="td-pane">
            <div class="td-pane-title">左侧原文</div>
            <textarea class="td-textarea" id="tdLeft" placeholder="输入左侧文本..."></textarea>
          </div>
          <div class="td-pane">
            <div class="td-pane-title">右侧原文</div>
            <textarea class="td-textarea" id="tdRight" placeholder="输入右侧文本..."></textarea>
          </div>
        </div>
        <div class="td-result-wrap">
          <div class="td-result-title">差异结果（左 / 右）</div>
          <div class="td-result" id="tdResult"></div>
        </div>
      </div>
    `;
  }

  static compare() {
    const left = (document.getElementById('tdLeft').value || '').split(/\n/);
    const right = (document.getElementById('tdRight').value || '').split(/\n/);
    const result = document.getElementById('tdResult');

    // LCS
    const m = left.length, n = right.length;
    const dp = Array.from({length:m+1},()=>Array(n+1).fill(0));
    for (let i=m-1;i>=0;i--) for (let j=n-1;j>=0;j--) {
      if (left[i]===right[j]) dp[i][j]=dp[i+1][j+1]+1;
      else dp[i][j]=Math.max(dp[i+1][j], dp[i][j+1]);
    }
    // Backtrack to get edit script
    let i=0,j=0;
    const ops=[];
    while (i<m && j<n) {
      if (left[i]===right[j]) { ops.push({type:'eq',l:left[i],r:right[j]}); i++; j++; }
      else if (dp[i+1][j] >= dp[i][j+1]) { ops.push({type:'del',l:left[i]}); i++; }
      else { ops.push({type:'add',r:right[j]}); j++; }
    }
    while (i<m) { ops.push({type:'del',l:left[i]}); i++; }
    while (j<n) { ops.push({type:'add',r:right[j]}); j++; }

    // Build aligned rows
    let html = '';
    let lnL=0, lnR=0;
    for (const op of ops) {
      if (op.type==='eq') {
        lnL++; lnR++;
        html += `<div class="td-row">
          <span class="td-ln">${lnL}</span>
          <span class="td-cell">${TextDiffTool.esc(op.l)}</span>
          <span class="td-ln">${lnR}</span>
          <span class="td-cell">${TextDiffTool.esc(op.r)}</span>
        </div>`;
      } else if (op.type==='del') {
        lnL++;
        html += `<div class="td-row">
          <span class="td-ln td-removed">${lnL}</span>
          <span class="td-cell td-removed">- ${TextDiffTool.esc(op.l)}</span>
          <span class="td-ln"></span>
          <span class="td-cell"></span>
        </div>`;
      } else {
        lnR++;
        html += `<div class="td-row">
          <span class="td-ln"></span>
          <span class="td-cell"></span>
          <span class="td-ln td-added">${lnR}</span>
          <span class="td-cell td-added">+ ${TextDiffTool.esc(op.r)}</span>
        </div>`;
      }
    }
    result.innerHTML = html || '<div style="padding:12px;color:var(--text-muted)">无差异</div>';
  }

  static clear() {
    document.getElementById('tdLeft').value='';
    document.getElementById('tdRight').value='';
    document.getElementById('tdResult').innerHTML='';
  }

  static esc(s){ return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

  init() {}
}

ToolsRegistry.register(new TextDiffTool());
