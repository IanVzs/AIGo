class PasswordGeneratorTool extends BaseTool {
  constructor() {
    super({
      id: 'password-generator',
      title: '密码生成器',
      description: '按规则随机生成强密码，可自定义长度与字符集，支持批量生成',
      category: '生成器',
      icon: '🔐',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }

  static DIGITS = '0123456789';
  static LOWER = 'abcdefghijklmnopqrstuvwxyz';
  static UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  /** 常用安全特殊字符（避免易混淆的引号与反斜杠） */
  static SPECIAL = '!@#$%^&*()-_=+[]{};:,.?/';

  renderUI() {
    return `
      <style>
        .pwd-gen-container { display: grid; gap: 12px; }
        .pwd-gen-section { background: var(--bg-tertiary); border-radius: 6px; padding: 12px; }
        .pwd-section-title { font-size: 12px; font-weight: 600; color: var(--text-primary); margin-bottom: 10px; display: flex; align-items: center; gap: 6px; }
        .pwd-row { display: flex; flex-wrap: wrap; gap: 12px 20px; align-items: center; margin-bottom: 10px; }
        .pwd-option-group { display: flex; flex-direction: column; gap: 4px; }
        .pwd-option-label { font-size: 11px; color: var(--text-secondary); font-weight: 500; }
        .pwd-length-input {
          width: 88px;
          padding: 6px 8px;
          font-size: 12px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
        }
        .pwd-length-input:focus { outline: none; border-color: var(--accent-primary); }
        .pwd-checkboxes { display: flex; flex-direction: column; gap: 8px; }
        .pwd-check-row { display: flex; flex-wrap: wrap; gap: 14px 18px; align-items: center; }
        .pwd-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-primary); cursor: pointer; user-select: none; }
        .pwd-check input { width: 14px; height: 14px; accent-color: var(--accent-primary); cursor: pointer; }
        .pwd-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
        .pwd-btn {
          padding: 8px 16px;
          font-size: 12px;
          font-weight: 500;
          border: none;
          border-radius: 4px;
          cursor: pointer;
          background: var(--accent-primary);
          color: white;
        }
        .pwd-btn:hover { background: var(--accent-secondary); }
        .pwd-btn-secondary {
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          color: var(--text-secondary);
        }
        .pwd-btn-secondary:hover { border-color: var(--accent-primary); color: var(--accent-primary); }
        .pwd-result-wrap {
          margin-top: 8px;
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 4px;
          padding: 12px;
          font-family: var(--font-mono);
          font-size: 13px;
          color: var(--text-primary);
          word-break: break-all;
          white-space: pre-wrap;
          min-height: 44px;
          display: flex;
          align-items: flex-start;
        }
        .pwd-hint { font-size: 11px; color: var(--text-muted); margin-top: 8px; line-height: 1.45; }
        .pwd-msg { font-size: 11px; margin-top: 8px; color: var(--accent-secondary); }
        .pwd-batch-section {
          margin-top: 12px;
          padding-top: 12px;
          border-top: 1px solid var(--border-color);
        }
        .pwd-batch-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
        .pwd-batch-input {
          width: 72px;
          padding: 6px 8px;
          font-size: 12px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
        }
        .pwd-batch-input:focus { outline: none; border-color: var(--accent-primary); }
      </style>
      <div class="pwd-gen-container">
        <div class="pwd-gen-section">
          <div class="pwd-section-title"><span>🔐</span><span>密码生成器</span></div>
          <div class="pwd-row">
            <div class="pwd-option-group">
              <label class="pwd-option-label" for="pwdLength">密码长度</label>
              <input type="number" class="pwd-length-input" id="pwdLength" min="4" max="256" value="16" />
            </div>
          </div>
          <div class="pwd-checkboxes">
            <span class="pwd-option-label">包含字符类型</span>
            <div class="pwd-check-row">
              <label class="pwd-check"><input type="checkbox" id="pwdOptDigits" checked /> 数字 (0-9)</label>
              <label class="pwd-check"><input type="checkbox" id="pwdOptLower" checked /> 小写字母 (a-z)</label>
              <label class="pwd-check"><input type="checkbox" id="pwdOptUpper" checked /> 大写字母 (A-Z)</label>
              <label class="pwd-check"><input type="checkbox" id="pwdOptSpecial" checked /> 特殊字符</label>
            </div>
          </div>
          <div class="pwd-actions">
            <button type="button" class="pwd-btn" onclick="PasswordGeneratorTool.generate()">生成密码</button>
            <button type="button" class="pwd-btn pwd-btn-secondary" onclick="PasswordGeneratorTool.copy()">复制</button>
          </div>
          <div class="pwd-batch-section">
            <span class="pwd-option-label" style="display:block;margin-bottom:8px;">批量生成</span>
            <div class="pwd-batch-row">
              <label class="pwd-option-label" for="pwdBatchCount" style="margin:0;">条数</label>
              <input type="number" class="pwd-batch-input" id="pwdBatchCount" min="1" max="100" value="5" />
              <button type="button" class="pwd-btn" onclick="PasswordGeneratorTool.batchGenerate()">批量生成</button>
            </div>
          </div>
          <div class="pwd-result-wrap" id="pwdResult">点击「生成密码」</div>
          <p class="pwd-hint">至少勾选一种字符类型；长度需不小于已选类型数量，以保证每种类型至少出现一次。批量结果每行一条，复制时包含换行。使用浏览器加密随机数生成。</p>
          <div class="pwd-msg" id="pwdMsg" style="display:none;"></div>
        </div>
      </div>
    `;
  }

  static _randomUint32() {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const a = new Uint32Array(1);
      crypto.getRandomValues(a);
      return a[0];
    }
    return (Math.random() * 0x100000000) >>> 0;
  }

  /** 均匀取 [0, max) */
  static _randomBelow(max) {
    if (max <= 0) return 0;
    return this._randomUint32() % max;
  }

  static _shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this._randomBelow(i + 1);
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  static _pickFromPool(pool) {
    return pool[this._randomBelow(pool.length)];
  }

  static _getOptions() {
    return {
      digits: document.getElementById('pwdOptDigits').checked,
      lower: document.getElementById('pwdOptLower').checked,
      upper: document.getElementById('pwdOptUpper').checked,
      special: document.getElementById('pwdOptSpecial').checked
    };
  }

  static _buildPools(opts) {
    const pools = [];
    if (opts.digits) pools.push({ name: 'digits', str: this.DIGITS });
    if (opts.lower) pools.push({ name: 'lower', str: this.LOWER });
    if (opts.upper) pools.push({ name: 'upper', str: this.UPPER });
    if (opts.special) pools.push({ name: 'special', str: this.SPECIAL });
    return pools;
  }

  static _showMsg(text, isError) {
    const el = document.getElementById('pwdMsg');
    if (!el) return;
    if (!text) {
      el.style.display = 'none';
      el.textContent = '';
      return;
    }
    el.style.display = 'block';
    el.textContent = text;
    el.style.color = isError ? '#e74c3c' : 'var(--text-muted)';
  }

  /** @returns {{ ok: boolean, pools?: Array, len?: number, err?: string }} */
  static _validateGenerationParams() {
    const len = parseInt(document.getElementById('pwdLength').value, 10);
    const opts = this._getOptions();
    const pools = this._buildPools(opts);
    if (!pools.length) {
      return { ok: false, err: '请至少勾选一种字符类型。' };
    }
    if (Number.isNaN(len) || len < 4) {
      return { ok: false, err: '长度请填写不小于 4 的整数。' };
    }
    if (len > 256) {
      return { ok: false, err: '长度请勿超过 256。' };
    }
    if (len < pools.length) {
      return {
        ok: false,
        err: '长度不能小于已选类型数（每种类型至少 1 个字符）。请增大长度或减少勾选。'
      };
    }
    return { ok: true, pools, len };
  }

  static _generateSingle(pools, len) {
    let combined = '';
    for (let i = 0; i < pools.length; i++) combined += pools[i].str;
    const chars = [];
    for (let i = 0; i < pools.length; i++) {
      chars.push(this._pickFromPool(pools[i].str));
    }
    while (chars.length < len) {
      chars.push(this._pickFromPool(combined));
    }
    this._shuffleInPlace(chars);
    return chars.join('');
  }

  static generate() {
    this._showMsg('', false);
    const resultEl = document.getElementById('pwdResult');
    const v = this._validateGenerationParams();
    if (!v.ok) {
      this._showMsg(v.err, true);
      return;
    }
    resultEl.textContent = this._generateSingle(v.pools, v.len);
  }

  static batchGenerate() {
    this._showMsg('', false);
    const resultEl = document.getElementById('pwdResult');
    const v = this._validateGenerationParams();
    if (!v.ok) {
      this._showMsg(v.err, true);
      return;
    }
    const count = parseInt(document.getElementById('pwdBatchCount').value, 10);
    if (Number.isNaN(count) || count < 1 || count > 100) {
      this._showMsg('批量条数请填写 1～100 之间的整数。', true);
      return;
    }
    const lines = [];
    for (let i = 0; i < count; i++) {
      lines.push(this._generateSingle(v.pools, v.len));
    }
    resultEl.textContent = lines.join('\n');
  }

  static copy() {
    const result = document.getElementById('pwdResult');
    const text = result.textContent.trim();
    if (!text || text === '点击「生成密码」') {
      this._showMsg('请先生成密码（单条或批量）。', true);
      return;
    }
    this._showMsg('', false);
    navigator.clipboard.writeText(text).then(() => {
      const prev = result.textContent;
      result.textContent = '✓ 已复制';
      setTimeout(() => {
        result.textContent = prev;
      }, 1200);
    }).catch(() => {
      alert('复制失败，请手动复制');
    });
  }

  init() {
    this._showMsg('', false);
  }
}

ToolsRegistry.register(new PasswordGeneratorTool());
