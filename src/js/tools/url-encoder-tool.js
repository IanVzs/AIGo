class UrlEncoderTool extends BaseTool {
  constructor() {
    super({
      id: 'url-encoder',
      title: 'URL编解码',
      description: 'URL编码和解码工具',
      category: '编码解码',
      icon: '🔗',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .url-container {
          display: grid;
          gap: 12px;
        }
        
        .url-section {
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
          margin-bottom: 10px;
        }
        
        .label {
          font-size: 11px;
          font-weight: 500;
          color: var(--text-secondary);
          margin-bottom: 4px;
          display: block;
        }
        
        .textarea {
          width: 100%;
          min-height: 80px;
          padding: 8px;
          font-family: var(--font-mono);
          font-size: 11px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          resize: vertical;
        }
        
        .textarea:focus {
          outline: none;
          border-color: var(--accent-primary);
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
        
        .result-box {
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 4px;
          padding: 8px;
          font-family: var(--font-mono);
          font-size: 11px;
          color: var(--text-primary);
          min-height: 48px;
          word-break: break-all;
          display: flex;
          align-items: flex-start;
        }
        
        .info-box {
          background: rgba(52, 152, 219, 0.1);
          border: 1px solid var(--accent-primary);
          border-radius: 4px;
          padding: 8px;
          font-size: 10px;
          color: var(--text-secondary);
          margin-top: 8px;
        }
        
        .tabs {
          display: flex;
          gap: 4px;
          margin-bottom: 10px;
          border-bottom: 1px solid var(--border-color);
        }
        
        .tab {
          padding: 6px 12px;
          font-size: 11px;
          font-weight: 500;
          color: var(--text-secondary);
          background: transparent;
          border: none;
          border-bottom: 2px solid transparent;
          cursor: pointer;
        }
        
        .tab:hover {
          color: var(--text-primary);
        }
        
        .tab.active {
          color: var(--accent-primary);
          border-bottom-color: var(--accent-primary);
        }
        
        .tab-content {
          display: none;
        }
        
        .tab-content.active {
          display: block;
        }
      </style>
      
      <div class="url-container">
        <div class="url-section">
          <div class="section-title">
            <span>🔗</span>
            <span>URL编解码工具</span>
          </div>
          
          <div class="tabs">
            <button class="tab active" onclick="UrlEncoderTool.switchTab('encode')">URL编码</button>
            <button class="tab" onclick="UrlEncoderTool.switchTab('decode')">URL解码</button>
          </div>
          
          <div class="tab-content active" id="encodeTab">
            <div class="input-group">
              <label class="label">原始URL</label>
              <textarea class="textarea" id="encodeInput" placeholder="https://example.com/path?name=张三"></textarea>
            </div>
            
            <div class="action-buttons">
              <button class="btn" onclick="UrlEncoderTool.encode()">编码</button>
              <button class="btn btn-secondary" onclick="UrlEncoderTool.copyEncode()">复制</button>
              <button class="btn btn-secondary" onclick="UrlEncoderTool.clearEncode()">清空</button>
            </div>
            
            <div class="input-group" style="margin-top: 10px;">
              <label class="label">编码结果</label>
              <div class="result-box" id="encodeResult">等待编码...</div>
            </div>
          </div>
          
          <div class="tab-content" id="decodeTab">
            <div class="input-group">
              <label class="label">编码后的URL</label>
              <textarea class="textarea" id="decodeInput" placeholder="https%3A%2F%2Fexample.com"></textarea>
            </div>
            
            <div class="action-buttons">
              <button class="btn" onclick="UrlEncoderTool.decode()">解码</button>
              <button class="btn btn-secondary" onclick="UrlEncoderTool.copyDecode()">复制</button>
              <button class="btn btn-secondary" onclick="UrlEncoderTool.clearDecode()">清空</button>
            </div>
            
            <div class="input-group" style="margin-top: 10px;">
              <label class="label">解码结果</label>
              <div class="result-box" id="decodeResult">等待解码...</div>
            </div>
          </div>
          
          <div class="info-box">
            <strong>ℹ️</strong> URL编码将不安全的ASCII字符转换为%后跟两位十六进制数的形式，常用于处理URL中的特殊字符和中文字符。
          </div>
        </div>
      </div>
    `;
  }
  
  static switchTab(tab) {
    const tabs = document.querySelectorAll('.tab');
    const contents = document.querySelectorAll('.tab-content');
    
    tabs.forEach(t => t.classList.remove('active'));
    contents.forEach(c => c.classList.remove('active'));
    
    if (tab === 'encode') {
      tabs[0].classList.add('active');
      document.getElementById('encodeTab').classList.add('active');
    } else {
      tabs[1].classList.add('active');
      document.getElementById('decodeTab').classList.add('active');
    }
  }
  
  static encode() {
    const input = document.getElementById('encodeInput').value;
    const result = document.getElementById('encodeResult');
    
    if (!input) {
      result.textContent = '请输入要编码的URL';
      return;
    }
    
    try {
      const encoded = encodeURIComponent(input);
      result.textContent = encoded;
    } catch (e) {
      result.textContent = `编码失败: ${e.message}`;
    }
  }
  
  static decode() {
    const input = document.getElementById('decodeInput').value;
    const result = document.getElementById('decodeResult');
    
    if (!input) {
      result.textContent = '请输入要解码的URL';
      return;
    }
    
    try {
      const decoded = decodeURIComponent(input);
      result.textContent = decoded;
    } catch (e) {
      result.textContent = `解码失败: ${e.message}`;
    }
  }
  
  static copyEncode() {
    const result = document.getElementById('encodeResult');
    const text = result.textContent;
    
    if (text === '等待编码...' || text === '请输入要编码的URL') {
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
  
  static copyDecode() {
    const result = document.getElementById('decodeResult');
    const text = result.textContent;
    
    if (text === '等待解码...' || text === '请输入要解码的URL') {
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
  
  static clearEncode() {
    document.getElementById('encodeInput').value = '';
    document.getElementById('encodeResult').textContent = '等待编码...';
  }
  
  static clearDecode() {
    document.getElementById('decodeInput').value = '';
    document.getElementById('decodeResult').textContent = '等待解码...';
  }
  
  init() {}
}

ToolsRegistry.register(new UrlEncoderTool());
