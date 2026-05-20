class DomainParserTool extends BaseTool {
  constructor() {
    super({
      id: 'domain-parser',
      title: '域名解析',
      description: '解析域名的各个组成部分',
      category: '网络工具',
      icon: '🌐',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .domain-parser-container {
          display: grid;
          gap: 12px;
        }
        
        .domain-section {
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
        
        .domain-input {
          width: 100%;
          padding: 10px 12px;
          font-size: 12px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          font-family: var(--font-mono);
        }
        
        .domain-input:focus {
          outline: none;
          border-color: var(--accent-primary);
        }
        
        .btn {
          padding: 10px 20px;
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
          margin-top: 10px;
        }
        
        .result-grid {
          display: grid;
          grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
          gap: 10px;
          margin-top: 10px;
        }
        
        .result-item {
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 4px;
          padding: 10px;
        }
        
        .result-item-label {
          font-size: 10px;
          color: var(--text-muted);
          margin-bottom: 4px;
          text-transform: uppercase;
        }
        
        .result-item-value {
          font-size: 13px;
          color: var(--text-primary);
          font-weight: 500;
          word-break: break-all;
        }
        
        .result-item-value.highlight {
          color: var(--accent-primary);
        }
        
        .result-placeholder {
          text-align: center;
          color: var(--text-muted);
          font-size: 12px;
          padding: 30px;
        }
        
        .url-structure {
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 4px;
          padding: 12px;
          margin-top: 10px;
          font-family: var(--font-mono);
          font-size: 12px;
          word-break: break-all;
          line-height: 1.8;
        }
        
        .url-part {
          padding: 2px 6px;
          border-radius: 3px;
          margin: 0 2px;
        }
        
        .part-protocol { background: #e3f2fd; color: #1976d2; }
        .part-host { background: #e8f5e9; color: #388e3c; }
        .part-port { background: #fff3e0; color: #f57c00; }
        .part-path { background: #fce4ec; color: #c2185b; }
        .part-query { background: #f3e5f5; color: #7b1fa2; }
        .part-hash { background: #e0f7fa; color: #00838f; }
        
        .legend {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
          margin-top: 10px;
          font-size: 10px;
        }
        
        .legend-item {
          display: flex;
          align-items: center;
          gap: 4px;
        }
        
        .legend-color {
          width: 12px;
          height: 12px;
          border-radius: 2px;
        }
      </style>
      
      <div class="domain-parser-container">
        <div class="domain-section">
          <div class="section-title">
            <span>🔗</span>
            <span>输入URL</span>
          </div>
          
          <input type="text" class="domain-input" id="urlInput" placeholder="https://www.example.com:8080/path/to/page?query=value#hash">
          
          <div class="action-buttons">
            <button class="btn" onclick="DomainParserTool.parse()">解析</button>
            <button class="btn btn-secondary" onclick="DomainParserTool.clear()">清空</button>
          </div>
        </div>
        
        <div class="domain-section">
          <div class="section-title">
            <span>📊</span>
            <span>解析结果</span>
          </div>
          
          <div id="resultArea">
            <div class="result-placeholder">输入URL后点击解析</div>
          </div>
          
          <div id="urlStructure"></div>
          
          <div class="legend" id="legend" style="display: none;">
            <div class="legend-item">
              <div class="legend-color part-protocol"></div>
              <span>协议</span>
            </div>
            <div class="legend-item">
              <div class="legend-color part-host"></div>
              <span>主机</span>
            </div>
            <div class="legend-item">
              <div class="legend-color part-port"></div>
              <span>端口</span>
            </div>
            <div class="legend-item">
              <div class="legend-color part-path"></div>
              <span>路径</span>
            </div>
            <div class="legend-item">
              <div class="legend-color part-query"></div>
              <span>查询参数</span>
            </div>
            <div class="legend-item">
              <div class="legend-color part-hash"></div>
              <span>锚点</span>
            </div>
          </div>
        </div>
        
        <div class="domain-section">
          <div class="section-title">
            <span>📋</span>
            <span>查询参数详情</span>
          </div>
          <div id="queryParams">
            <div class="result-placeholder">解析URL后显示查询参数</div>
          </div>
        </div>
      </div>
    `;
  }
  
  static parse() {
    const input = document.getElementById('urlInput').value.trim();
    const resultArea = document.getElementById('resultArea');
    const urlStructure = document.getElementById('urlStructure');
    const queryParams = document.getElementById('queryParams');
    const legend = document.getElementById('legend');
    
    if (!input) {
      resultArea.innerHTML = '<div class="result-placeholder">请输入URL</div>';
      urlStructure.innerHTML = '';
      queryParams.innerHTML = '<div class="result-placeholder">解析URL后显示查询参数</div>';
      legend.style.display = 'none';
      return;
    }
    
    try {
      const url = new URL(input);
      
      const hostname = url.hostname;
      const parts = hostname.split('.');
      const tld = parts.length > 1 ? parts[parts.length - 1] : '';
      const domain = parts.length > 1 ? parts[parts.length - 2] : hostname;
      const subdomain = parts.length > 2 ? parts.slice(0, -2).join('.') : '';
      
      resultArea.innerHTML = `
        <div class="result-grid">
          <div class="result-item">
            <div class="result-item-label">协议</div>
            <div class="result-item-value highlight">${url.protocol.replace(':', '')}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">主机名</div>
            <div class="result-item-value">${url.hostname}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">端口</div>
            <div class="result-item-value">${url.port || '默认'}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">顶级域名</div>
            <div class="result-item-value">${tld}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">主域名</div>
            <div class="result-item-value">${domain}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">子域名</div>
            <div class="result-item-value">${subdomain || '无'}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">路径</div>
            <div class="result-item-value">${url.pathname || '/'}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">锚点</div>
            <div class="result-item-value">${url.hash || '无'}</div>
          </div>
        </div>
      `;
      
      urlStructure.innerHTML = `
        <span class="url-part part-protocol">${url.protocol}//</span><span class="url-part part-host">${url.hostname}</span>${url.port ? `<span class="url-part part-port">:${url.port}</span>` : ''}<span class="url-part part-path">${url.pathname}</span>${url.search ? `<span class="url-part part-query">${url.search}</span>` : ''}${url.hash ? `<span class="url-part part-hash">${url.hash}</span>` : ''}
      `;
      legend.style.display = 'flex';
      
      if (url.search) {
        const params = new URLSearchParams(url.search);
        const paramArray = Array.from(params.entries());
        
        if (paramArray.length > 0) {
          queryParams.innerHTML = `
            <table style="width: 100%; border-collapse: collapse; font-size: 11px;">
              <thead>
                <tr>
                  <th style="padding: 8px; text-align: left; border-bottom: 1px solid var(--border-color); color: var(--text-muted);">参数名</th>
                  <th style="padding: 8px; text-align: left; border-bottom: 1px solid var(--border-color); color: var(--text-muted);">值</th>
                </tr>
              </thead>
              <tbody>
                ${paramArray.map(([key, value]) => `
                  <tr>
                    <td style="padding: 8px; border-bottom: 1px solid var(--border-color); color: var(--accent-primary); font-family: var(--font-mono);">${DomainParserTool.escapeHtml(key)}</td>
                    <td style="padding: 8px; border-bottom: 1px solid var(--border-color); font-family: var(--font-mono);">${DomainParserTool.escapeHtml(value)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          `;
        } else {
          queryParams.innerHTML = '<div class="result-placeholder">无查询参数</div>';
        }
      } else {
        queryParams.innerHTML = '<div class="result-placeholder">无查询参数</div>';
      }
    } catch (error) {
      resultArea.innerHTML = `<div class="result-placeholder" style="color: #e74c3c;">URL解析失败: ${error.message}</div>`;
      urlStructure.innerHTML = '';
      queryParams.innerHTML = '<div class="result-placeholder">解析URL后显示查询参数</div>';
      legend.style.display = 'none';
    }
  }
  
  static clear() {
    document.getElementById('urlInput').value = '';
    document.getElementById('resultArea').innerHTML = '<div class="result-placeholder">输入URL后点击解析</div>';
    document.getElementById('urlStructure').innerHTML = '';
    document.getElementById('queryParams').innerHTML = '<div class="result-placeholder">解析URL后显示查询参数</div>';
    document.getElementById('legend').style.display = 'none';
  }
  
  static escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
  
  init() {}
}

ToolsRegistry.register(new DomainParserTool());
