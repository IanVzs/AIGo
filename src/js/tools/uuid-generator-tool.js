class UuidGeneratorTool extends BaseTool {
  constructor() {
    super({
      id: 'uuid-generator',
      title: 'UUID生成器',
      description: '生成各种格式的UUID唯一标识符',
      category: '生成器',
      icon: '🔑',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .uuid-container {
          display: grid;
          gap: 12px;
        }
        
        .uuid-section {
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
        
        .uuid-options {
          display: flex;
          gap: 12px;
          margin-bottom: 10px;
          flex-wrap: wrap;
        }
        
        .option-group {
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        
        .option-label {
          font-size: 11px;
          color: var(--text-secondary);
          font-weight: 500;
        }
        
        .select {
          padding: 5px 8px;
          font-size: 11px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          cursor: pointer;
        }
        
        .select:focus {
          outline: none;
          border-color: var(--accent-primary);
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
        
        .action-buttons {
          display: flex;
          gap: 6px;
          margin-bottom: 10px;
        }
        
        .uuid-result {
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 4px;
          padding: 10px;
          font-family: var(--font-mono);
          font-size: 12px;
          color: var(--text-primary);
          word-break: break-all;
          min-height: 40px;
          display: flex;
          align-items: center;
          justify-content: center;
          text-align: center;
        }
        
        .uuid-history {
          margin-top: 10px;
        }
        
        .history-title {
          font-size: 11px;
          font-weight: 500;
          color: var(--text-secondary);
          margin-bottom: 6px;
        }
        
        .history-list {
          max-height: 120px;
          overflow-y: auto;
        }
        
        .history-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 8px;
          background: var(--bg-secondary);
          border-radius: 4px;
          margin-bottom: 4px;
          font-family: var(--font-mono);
          font-size: 10px;
          color: var(--text-primary);
        }
        
        .history-item:hover {
          background: var(--bg-primary);
        }
        
        .history-actions {
          display: flex;
          gap: 4px;
        }
        
        .history-btn {
          padding: 2px 8px;
          font-size: 10px;
          background: var(--accent-primary);
          color: white;
          border: none;
          border-radius: 3px;
          cursor: pointer;
        }
        
        .history-btn:hover {
          background: var(--accent-secondary);
        }
        
        .batch-section {
          margin-top: 10px;
          padding-top: 10px;
          border-top: 1px solid var(--border-color);
        }
        
        .batch-input {
          width: 80px;
          padding: 5px 8px;
          font-size: 11px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
        }
        
        .batch-input:focus {
          outline: none;
          border-color: var(--accent-primary);
        }
      </style>
      
      <div class="uuid-container">
        <div class="uuid-section">
          <div class="section-title">
            <span>🔑</span>
            <span>UUID生成器</span>
          </div>
          
          <div class="uuid-options">
            <div class="option-group">
              <label class="option-label">版本</label>
              <select class="select" id="uuidVersion">
                <option value="v4">UUID v4 (随机)</option>
                <option value="v1">UUID v1 (基于时间)</option>
              </select>
            </div>
            
            <div class="option-group">
              <label class="option-label">格式</label>
              <select class="select" id="uuidFormat">
                <option value="standard">标准格式</option>
                <option value="uppercase">大写格式</option>
                <option value="nodash">无横线格式</option>
                <option value="brackets">带花括号格式</option>
              </select>
            </div>
          </div>
          
          <div class="action-buttons">
            <button class="btn" onclick="UuidGeneratorTool.generate()">生成UUID</button>
            <button class="btn btn-secondary" onclick="UuidGeneratorTool.copy()">复制</button>
            <button class="btn btn-secondary" onclick="UuidGeneratorTool.clearHistory()">清空历史</button>
          </div>
          
          <div class="uuid-result" id="uuidResult">点击生成按钮创建UUID</div>
          
          <div class="uuid-history">
            <div class="history-title">生成历史</div>
            <div class="history-list" id="historyList"></div>
          </div>
          
          <div class="batch-section">
            <div class="action-buttons">
              <input type="number" class="batch-input" id="batchCount" value="5" min="1" max="100" placeholder="数量">
              <button class="btn" onclick="UuidGeneratorTool.batchGenerate()">批量生成</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }
  
  static generate() {
    const version = document.getElementById('uuidVersion').value;
    const format = document.getElementById('uuidFormat').value;
    let uuid;
    
    if (version === 'v4') {
      uuid = this.generateV4();
    } else {
      uuid = this.generateV1();
    }
    
    uuid = this.formatUuid(uuid, format);
    
    const result = document.getElementById('uuidResult');
    result.textContent = uuid;
    
    this.addToHistory(uuid);
  }
  
  static generateV4() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }
  
  static generateV1() {
    const timestamp = Date.now();
    const random = Math.random().toString(36).substring(2, 15);
    const nodeId = Math.random().toString(36).substring(2, 10);
    
    const timeHex = timestamp.toString(16).padStart(12, '0');
    const clockSeq = Math.floor(Math.random() * 0x3fff).toString(16).padStart(4, '0');
    
    return `${timeHex.substring(0, 8)}-${timeHex.substring(8, 12)}-1${clockSeq.substring(1)}-${random.substring(0, 4)}-${nodeId}`;
  }
  
  static formatUuid(uuid, format) {
    switch (format) {
      case 'uppercase':
        return uuid.toUpperCase();
      case 'nodash':
        return uuid.replace(/-/g, '');
      case 'brackets':
        return `{${uuid}}`;
      default:
        return uuid;
    }
  }
  
  static batchGenerate() {
    const count = parseInt(document.getElementById('batchCount').value);
    if (count < 1 || count > 100) {
      alert('请输入1-100之间的数字');
      return;
    }
    
    const version = document.getElementById('uuidVersion').value;
    const format = document.getElementById('uuidFormat').value;
    const uuids = [];
    
    for (let i = 0; i < count; i++) {
      let uuid;
      if (version === 'v4') {
        uuid = this.generateV4();
      } else {
        uuid = this.generateV1();
      }
      uuid = this.formatUuid(uuid, format);
      uuids.push(uuid);
    }
    
    const result = document.getElementById('uuidResult');
    result.textContent = uuids.join('\n');
    
    uuids.forEach(uuid => this.addToHistory(uuid));
  }
  
  static copy() {
    const result = document.getElementById('uuidResult');
    const text = result.textContent;
    
    if (text === '点击生成按钮创建UUID') {
      return;
    }
    
    navigator.clipboard.writeText(text).then(() => {
      const originalText = result.textContent;
      result.textContent = '✓ 已复制';
      setTimeout(() => {
        result.textContent = originalText;
      }, 1500);
    }).catch(() => {
      alert('复制失败，请手动复制');
    });
  }
  
  static addToHistory(uuid) {
    let history = JSON.parse(localStorage.getItem('uuidHistory') || '[]');
    history.unshift(uuid);
    
    if (history.length > 20) {
      history = history.slice(0, 20);
    }
    
    localStorage.setItem('uuidHistory', JSON.stringify(history));
    this.renderHistory();
  }
  
  static renderHistory() {
    const historyList = document.getElementById('historyList');
    const history = JSON.parse(localStorage.getItem('uuidHistory') || '[]');
    
    if (history.length === 0) {
      historyList.innerHTML = '<div style="text-align: center; color: var(--text-muted); padding: 10px; font-size: 11px;">暂无历史记录</div>';
      return;
    }
    
    historyList.innerHTML = history.map((uuid, index) => `
      <div class="history-item">
        <span>${uuid}</span>
        <div class="history-actions">
          <button class="history-btn" onclick="UuidGeneratorTool.copyHistoryItem(${index})">复制</button>
        </div>
      </div>
    `).join('');
  }
  
  static copyHistoryItem(index) {
    const history = JSON.parse(localStorage.getItem('uuidHistory') || '[]');
    const uuid = history[index];
    
    navigator.clipboard.writeText(uuid).then(() => {
      alert('已复制到剪贴板');
    }).catch(() => {
      alert('复制失败');
    });
  }
  
  static clearHistory() {
    localStorage.removeItem('uuidHistory');
    this.renderHistory();
  }
  
  init() {
    this.renderHistory();
  }
}

ToolsRegistry.register(new UuidGeneratorTool());
