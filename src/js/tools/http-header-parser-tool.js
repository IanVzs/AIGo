class HttpHeaderParserTool extends BaseTool {
  constructor() {
    super({
      id: 'http-header-parser',
      title: 'HTTP Header解析',
      description: '解析和格式化HTTP请求头',
      category: '网络工具',
      icon: '📡',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .http-header-container {
          display: grid;
          gap: 12px;
        }
        
        .header-section {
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
        
        .header-textarea {
          width: 100%;
          min-height: 120px;
          padding: 10px;
          font-size: 11px;
          font-family: var(--font-mono);
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          resize: vertical;
        }
        
        .header-textarea:focus {
          outline: none;
          border-color: var(--accent-primary);
        }
        
        .btn {
          padding: 8px 16px;
          font-size: 12px;
          font-weight: 500;
          border: none;
          border-radius: 4px;
          cursor: pointer;
          background: var(--accent-primary);
          color: white;
          transition: background-color 0.2s, color 0.2s;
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
          gap: 8px;
          flex-wrap: wrap;
          margin-top: 10px;
        }
        
        .result-table {
          width: 100%;
          border-collapse: collapse;
          margin-top: 10px;
          font-size: 11px;
        }
        
        .result-table th,
        .result-table td {
          padding: 8px 10px;
          text-align: left;
          border-bottom: 1px solid var(--border-color);
        }
        
        .result-table th {
          background: var(--bg-secondary);
          color: var(--text-muted);
          font-weight: 500;
          text-transform: uppercase;
          font-size: 10px;
        }
        
        .result-table td {
          color: var(--text-primary);
        }
        
        .result-table tr:hover td {
          background: var(--bg-secondary);
        }
        
        .key-cell {
          color: var(--accent-primary);
          font-weight: 500;
          font-family: var(--font-mono);
        }
        
        .value-cell {
          word-break: break-all;
        }
        
        .result-placeholder {
          text-align: center;
          color: var(--text-muted);
          font-size: 12px;
          padding: 30px;
        }
        
        .common-headers {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          margin-top: 10px;
        }
        
        .common-header-tag {
          padding: 4px 10px;
          font-size: 10px;
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 12px;
          color: var(--text-secondary);
          cursor: pointer;
          transition: background-color 0.2s, color 0.2s;
        }
        
        .common-header-tag:hover {
          border-color: var(--accent-primary);
          color: var(--accent-primary);
        }
      </style>
      
      <div class="http-header-container">
        <div class="header-section">
          <div class="section-title">
            <span>📝</span>
            <span>输入HTTP Header</span>
          </div>
          
          <textarea class="header-textarea" id="headerInput" placeholder="Content-Type: application/json&#10;Authorization: Bearer token&#10;User-Agent: Mozilla/5.0..."></textarea>
          
          <div class="action-buttons">
            <button class="btn" onclick="HttpHeaderParserTool.parse()">解析</button>
            <button class="btn btn-secondary" onclick="HttpHeaderParserTool.format()">格式化</button>
            <button class="btn btn-secondary" onclick="HttpHeaderParserTool.copy()">复制JSON</button>
            <button class="btn btn-secondary" onclick="HttpHeaderParserTool.clear()">清空</button>
          </div>
        </div>
        
        <div class="header-section">
          <div class="section-title">
            <span>🔍</span>
            <span>常用Header说明</span>
          </div>
          <div class="common-headers">
            <span class="common-header-tag" onclick="HttpHeaderParserTool.showInfo('content-type')">Content-Type</span>
            <span class="common-header-tag" onclick="HttpHeaderParserTool.showInfo('authorization')">Authorization</span>
            <span class="common-header-tag" onclick="HttpHeaderParserTool.showInfo('user-agent')">User-Agent</span>
            <span class="common-header-tag" onclick="HttpHeaderParserTool.showInfo('accept')">Accept</span>
            <span class="common-header-tag" onclick="HttpHeaderParserTool.showInfo('cache-control')">Cache-Control</span>
            <span class="common-header-tag" onclick="HttpHeaderParserTool.showInfo('cookie')">Cookie</span>
          </div>
          <div id="headerInfo" style="margin-top: 10px; font-size: 11px; color: var(--text-secondary); line-height: 1.6;"></div>
        </div>
        
        <div class="header-section">
          <div class="section-title">
            <span>📊</span>
            <span>解析结果</span>
          </div>
          <div id="resultArea">
            <div class="result-placeholder">输入HTTP Header后点击解析</div>
          </div>
        </div>
      </div>
    `;
  }
  
  static headerInfo = {
    'content-type': 'Content-Type: 指定请求或响应的媒体类型。常用值: application/json, text/html, multipart/form-data, application/x-www-form-urlencoded',
    'authorization': 'Authorization: 包含用于验证用户代理身份的凭据。常用格式: Bearer token, Basic base64(user:pass)',
    'user-agent': 'User-Agent: 包含发起请求的用户代理软件信息。用于服务器识别客户端类型。',
    'accept': 'Accept: 告知服务器客户端可处理的媒体类型。如: application/json, text/html, */*',
    'cache-control': 'Cache-Control: 指定请求和响应的缓存机制。如: no-cache, max-age=3600, no-store',
    'cookie': 'Cookie: 包含之前服务器设置的HTTP Cookie。用于会话管理和用户追踪。'
  };
  
  static parse() {
    const input = document.getElementById('headerInput').value.trim();
    const resultArea = document.getElementById('resultArea');
    
    if (!input) {
      resultArea.innerHTML = '<div class="result-placeholder">请输入HTTP Header</div>';
      return;
    }
    
    const headers = {};
    const lines = input.split('\n');
    
    lines.forEach(line => {
      const colonIndex = line.indexOf(':');
      if (colonIndex > 0) {
        const key = line.substring(0, colonIndex).trim();
        const value = line.substring(colonIndex + 1).trim();
        if (key) {
          headers[key] = value;
        }
      }
    });
    
    const keys = Object.keys(headers);
    
    if (keys.length === 0) {
      resultArea.innerHTML = '<div class="result-placeholder" style="color: #e74c3c;">未解析到有效的Header</div>';
      return;
    }
    
    resultArea.innerHTML = `
      <table class="result-table">
        <thead>
          <tr>
            <th>Header名称</th>
            <th>值</th>
          </tr>
        </thead>
        <tbody>
          ${keys.map(key => `
            <tr>
              <td class="key-cell">${HttpHeaderParserTool.escapeHtml(key)}</td>
              <td class="value-cell">${HttpHeaderParserTool.escapeHtml(headers[key])}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      <div style="margin-top: 10px; font-size: 11px; color: var(--text-muted);">
        共解析 ${keys.length} 个Header
      </div>
    `;
  }
  
  static format() {
    const input = document.getElementById('headerInput');
    const lines = input.value.split('\n').filter(line => line.trim());
    
    const formatted = lines.map(line => {
      const colonIndex = line.indexOf(':');
      if (colonIndex > 0) {
        const key = line.substring(0, colonIndex).trim();
        const value = line.substring(colonIndex + 1).trim();
        return `${key}: ${value}`;
      }
      return line;
    }).join('\n');
    
    input.value = formatted;
  }
  
  static copy() {
    const input = document.getElementById('headerInput').value.trim();
    if (!input) {
      alert('没有内容可复制');
      return;
    }
    
    const headers = {};
    const lines = input.split('\n');
    
    lines.forEach(line => {
      const colonIndex = line.indexOf(':');
      if (colonIndex > 0) {
        const key = line.substring(0, colonIndex).trim();
        const value = line.substring(colonIndex + 1).trim();
        if (key) {
          headers[key] = value;
        }
      }
    });
    
    navigator.clipboard.writeText(JSON.stringify(headers, null, 2)).then(() => {
      alert('已复制为JSON格式');
    }).catch(() => {
      alert('复制失败');
    });
  }
  
  static clear() {
    document.getElementById('headerInput').value = '';
    document.getElementById('resultArea').innerHTML = '<div class="result-placeholder">输入HTTP Header后点击解析</div>';
  }
  
  static showInfo(key) {
    document.getElementById('headerInfo').innerHTML = `<strong>${key}:</strong> ${HttpHeaderParserTool.headerInfo[key] || '暂无说明'}`;
  }
  
  static escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
  
  init() {}
}

ToolsRegistry.register(new HttpHeaderParserTool());
