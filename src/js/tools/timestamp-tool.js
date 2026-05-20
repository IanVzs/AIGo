class TimestampTool extends BaseTool {
  constructor() {
    super({
      id: 'timestamp',
      title: '时间戳转换',
      description: 'Unix时间戳与日期时间相互转换',
      category: '时间处理',
      icon: '🕐',
      render: () => this.renderUI(),
      onOpen: () => this.init(),
      onClose: () => this.stopClock()
    });
    this._clockTimer = null;
  }
  
  renderUI() {
    return `
      <style>
        .timestamp-container {
          display: grid;
          gap: 12px;
        }
        
        .timestamp-section {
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
        
        .input-group {
          display: flex;
          gap: 8px;
          margin-bottom: 8px;
        }
        
        .timestamp-input {
          flex: 1;
          padding: 6px 8px;
          font-size: 11px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
        }
        
        .timestamp-input:focus {
          outline: none;
          border-color: var(--accent-primary);
        }
        
        .btn {
          padding: 6px 12px;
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
        
        .result-box {
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 4px;
          padding: 8px;
          font-family: var(--font-mono);
          font-size: 11px;
          color: var(--text-primary);
          min-height: 32px;
          display: flex;
          align-items: center;
        }
        
        .current-time {
          text-align: center;
          padding: 12px;
          background: linear-gradient(135deg, var(--accent-primary), var(--accent-secondary));
          border-radius: 6px;
          color: white;
        }
        
        .current-time-label {
          font-size: 11px;
          opacity: 0.9;
          margin-bottom: 4px;
        }
        
        .current-time-value {
          font-size: 16px;
          font-weight: 600;
          font-family: var(--font-mono);
        }
        
        .current-timestamp {
          font-size: 12px;
          margin-top: 4px;
          opacity: 0.9;
        }
      </style>
      
      <div class="timestamp-container">
        <div class="current-time">
          <div class="current-time-label">当前时间</div>
          <div class="current-time-value" id="currentTime"></div>
          <div class="current-timestamp" id="currentTimestamp"></div>
        </div>
        
        <div class="timestamp-section">
          <div class="section-title">
            <span>📅</span>
            <span>时间戳 → 日期时间</span>
          </div>
          <div class="input-group">
            <input type="text" class="timestamp-input" id="timestampInput" placeholder="输入Unix时间戳（秒或毫秒）">
            <button class="btn" onclick="TimestampTool.convertToDateTime()">转换</button>
          </div>
          <div class="result-box" id="timestampResult">等待输入...</div>
        </div>
        
        <div class="timestamp-section">
          <div class="section-title">
            <span>📅</span>
            <span>日期时间 → 时间戳</span>
          </div>
          <div class="input-group">
            <input type="datetime-local" class="timestamp-input" id="datetimeInput">
            <button class="btn" onclick="TimestampTool.convertToTimestamp()">转换</button>
          </div>
          <div class="result-box" id="datetimeResult">等待输入...</div>
        </div>
      </div>
    `;
  }
  
  static convertToDateTime() {
    const input = document.getElementById('timestampInput').value.trim();
    const result = document.getElementById('timestampResult');
    
    if (!input) {
      result.textContent = '请输入时间戳';
      return;
    }
    
    const timestamp = parseInt(input);
    if (isNaN(timestamp)) {
      result.textContent = '请输入有效的数字';
      return;
    }
    
    let date;
    if (timestamp > 9999999999) {
      date = new Date(timestamp);
    } else {
      date = new Date(timestamp * 1000);
    }
    
    if (isNaN(date.getTime())) {
      result.textContent = '无效的时间戳';
      return;
    }
    
    const options = {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    };
    
    result.textContent = date.toLocaleString('zh-CN', options);
  }
  
  static convertToTimestamp() {
    const input = document.getElementById('datetimeInput').value;
    const result = document.getElementById('datetimeResult');
    
    if (!input) {
      result.textContent = '请选择日期时间';
      return;
    }
    
    const date = new Date(input);
    if (isNaN(date.getTime())) {
      result.textContent = '无效的日期时间';
      return;
    }
    
    const timestamp = Math.floor(date.getTime() / 1000);
    result.textContent = `秒: ${timestamp} | 毫秒: ${timestamp * 1000}`;
  }
  
  init() {
    this.stopClock();
    this.updateCurrentTime();
    this._clockTimer = setInterval(() => this.updateCurrentTime(), 1000);
  }

  stopClock() {
    if (this._clockTimer) {
      clearInterval(this._clockTimer);
      this._clockTimer = null;
    }
  }
  
  updateCurrentTime() {
    const now = new Date();
    const options = {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    };
    
    const timeEl = document.getElementById('currentTime');
    const tsEl = document.getElementById('currentTimestamp');
    
    if (timeEl) timeEl.textContent = now.toLocaleString('zh-CN', options);
    if (tsEl) tsEl.textContent = `时间戳: ${Math.floor(now.getTime() / 1000)}`;
  }
}

ToolsRegistry.register(new TimestampTool());
