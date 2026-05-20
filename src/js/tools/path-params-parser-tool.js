class PathParamsParserTool extends BaseTool {
  constructor() {
    super({
      id: 'path-params-parser',
      title: '路径参数解析',
      description: '解析URL路径参数和模板匹配',
      category: '网络工具',
      icon: '🛤️',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .path-params-container {
          display: grid;
          gap: 12px;
        }
        
        .path-section {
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
        
        .path-input {
          width: 100%;
          padding: 10px 12px;
          font-size: 12px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          font-family: var(--font-mono);
        }
        
        .path-input:focus {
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
          grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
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
          font-family: var(--font-mono);
          word-break: break-all;
        }
        
        .result-placeholder {
          text-align: center;
          color: var(--text-muted);
          font-size: 12px;
          padding: 30px;
        }
        
        .match-result {
          margin-top: 10px;
          padding: 10px;
          border-radius: 4px;
          font-size: 12px;
        }
        
        .match-success {
          background: #d4edda;
          color: #155724;
          border: 1px solid #c3e6cb;
        }
        
        .match-fail {
          background: #f8d7da;
          color: #721c24;
          border: 1px solid #f5c6cb;
        }
        
        .params-table {
          width: 100%;
          border-collapse: collapse;
          margin-top: 10px;
          font-size: 11px;
        }
        
        .params-table th,
        .params-table td {
          padding: 8px 10px;
          text-align: left;
          border-bottom: 1px solid var(--border-color);
        }
        
        .params-table th {
          background: var(--bg-secondary);
          color: var(--text-muted);
          font-weight: 500;
        }
        
        .params-table td {
          font-family: var(--font-mono);
        }
        
        .param-key {
          color: var(--accent-primary);
        }
        
        .example-list {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          margin-top: 8px;
        }
        
        .example-item {
          padding: 4px 10px;
          font-size: 10px;
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          border-radius: 12px;
          color: var(--text-secondary);
          cursor: pointer;
        }
        
        .example-item:hover {
          border-color: var(--accent-primary);
          color: var(--accent-primary);
        }
      </style>
      
      <div class="path-params-container">
        <div class="path-section">
          <div class="section-title">
            <span>📝</span>
            <span>路径模板</span>
          </div>
          <input type="text" class="path-input" id="pathTemplate" placeholder="/api/users/:userId/posts/:postId">
          <div class="example-list">
            <span class="example-item" onclick="PathParamsParserTool.setTemplate('/api/users/:id')">/api/users/:id</span>
            <span class="example-item" onclick="PathParamsParserTool.setTemplate('/users/:userId/posts/:postId')">/users/:userId/posts/:postId</span>
            <span class="example-item" onclick="PathParamsParserTool.setTemplate('/api/v:version/resource/:id')">/api/v:version/resource/:id</span>
          </div>
        </div>
        
        <div class="path-section">
          <div class="section-title">
            <span>🔗</span>
            <span>实际路径</span>
          </div>
          <input type="text" class="path-input" id="actualPath" placeholder="/api/users/123/posts/456">
        </div>
        
        <div class="action-buttons">
          <button class="btn" onclick="PathParamsParserTool.parse()">解析参数</button>
          <button class="btn btn-secondary" onclick="PathParamsParserTool.clear()">清空</button>
        </div>
        
        <div class="path-section">
          <div class="section-title">
            <span>📊</span>
            <span>解析结果</span>
          </div>
          <div id="resultArea">
            <div class="result-placeholder">输入模板和路径后点击解析</div>
          </div>
        </div>
        
        <div class="path-section">
          <div class="section-title">
            <span>📋</span>
            <span>提取的参数</span>
          </div>
          <div id="paramsArea">
            <div class="result-placeholder">解析后显示参数</div>
          </div>
        </div>
      </div>
    `;
  }
  
  static setTemplate(template) {
    document.getElementById('pathTemplate').value = template;
  }
  
  static parse() {
    const template = document.getElementById('pathTemplate').value.trim();
    const actualPath = document.getElementById('actualPath').value.trim();
    const resultArea = document.getElementById('resultArea');
    const paramsArea = document.getElementById('paramsArea');
    
    if (!template || !actualPath) {
      resultArea.innerHTML = '<div class="result-placeholder" style="color: #e74c3c;">请输入模板和实际路径</div>';
      return;
    }
    
    const templateParts = template.split('/').filter(p => p);
    const pathParts = actualPath.split('/').filter(p => p);
    
    if (templateParts.length !== pathParts.length) {
      resultArea.innerHTML = `
        <div class="match-result match-fail">
          ❌ 路径不匹配：模板有 ${templateParts.length} 段，实际路径有 ${pathParts.length} 段
        </div>
      `;
      paramsArea.innerHTML = '<div class="result-placeholder">路径段数不匹配</div>';
      return;
    }
    
    const params = {};
    let match = true;
    
    for (let i = 0; i < templateParts.length; i++) {
      const templatePart = templateParts[i];
      const pathPart = pathParts[i];
      
      if (templatePart.startsWith(':')) {
        const paramName = templatePart.substring(1);
        params[paramName] = pathPart;
      } else if (templatePart !== pathPart) {
        match = false;
        break;
      }
    }
    
    if (!match) {
      resultArea.innerHTML = `
        <div class="match-result match-fail">
          ❌ 路径结构不匹配
        </div>
      `;
      paramsArea.innerHTML = '<div class="result-placeholder">路径结构不匹配</div>';
      return;
    }
    
    resultArea.innerHTML = `
      <div class="match-result match-success">
        ✓ 路径匹配成功
      </div>
    `;
    
    const paramKeys = Object.keys(params);
    
    if (paramKeys.length === 0) {
      paramsArea.innerHTML = '<div class="result-placeholder">该路径没有参数</div>';
    } else {
      paramsArea.innerHTML = `
        <table class="params-table">
          <thead>
            <tr>
              <th>参数名</th>
              <th>值</th>
            </tr>
          </thead>
          <tbody>
            ${paramKeys.map(key => `
              <tr>
                <td class="param-key">:${key}</td>
                <td>${PathParamsParserTool.escapeHtml(params[key])}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }
  }
  
  static clear() {
    document.getElementById('pathTemplate').value = '';
    document.getElementById('actualPath').value = '';
    document.getElementById('resultArea').innerHTML = '<div class="result-placeholder">输入模板和路径后点击解析</div>';
    document.getElementById('paramsArea').innerHTML = '<div class="result-placeholder">解析后显示参数</div>';
  }
  
  static escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
  
  init() {}
}

ToolsRegistry.register(new PathParamsParserTool());
