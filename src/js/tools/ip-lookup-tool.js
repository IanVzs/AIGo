class IpLookupTool extends BaseTool {
  constructor() {
    super({
      id: 'ip-lookup',
      title: 'IP地址查询',
      description: '查询IP地址的地理位置信息',
      category: '网络工具',
      icon: '🌍',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .ip-lookup-container {
          display: grid;
          gap: 12px;
        }
        
        .ip-section {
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
        
        .ip-input {
          width: 100%;
          padding: 10px 12px;
          font-size: 12px;
          border: 1px solid var(--border-color);
          border-radius: 4px;
          background: var(--bg-secondary);
          color: var(--text-primary);
          font-family: var(--font-mono);
        }
        
        .ip-input:focus {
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
        
        .my-ip-section {
          background: linear-gradient(135deg, var(--accent-primary), var(--accent-secondary));
          border-radius: 6px;
          padding: 15px;
          text-align: center;
          color: white;
        }
        
        .my-ip-label {
          font-size: 11px;
          opacity: 0.9;
          margin-bottom: 4px;
        }
        
        .my-ip-value {
          font-size: 18px;
          font-weight: 600;
          font-family: var(--font-mono);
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
        }
        
        .result-placeholder {
          text-align: center;
          color: var(--text-muted);
          font-size: 12px;
          padding: 30px;
        }
        
        .loading::after {
          content: '';
          display: inline-block;
          width: 12px;
          height: 12px;
          border: 2px solid transparent;
          border-top-color: currentColor;
          border-radius: 50%;
          animation: spin 0.8s linear infinite;
          margin-left: 6px;
        }
        
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
        
        .history-list {
          max-height: 120px;
          overflow-y: auto;
        }
        
        .history-item {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 6px 8px;
          background: var(--bg-secondary);
          border-radius: 4px;
          margin-bottom: 4px;
          font-size: 11px;
          cursor: pointer;
        }
        
        .history-item:hover {
          background: var(--bg-primary);
        }
        
        .history-ip {
          font-family: var(--font-mono);
          color: var(--accent-primary);
        }
        
        .history-location {
          color: var(--text-muted);
        }
      </style>
      
      <div class="ip-lookup-container">
        <div class="my-ip-section">
          <div class="my-ip-label">我的IP地址</div>
          <div class="my-ip-value" id="myIp">获取中...</div>
        </div>
        
        <div class="ip-section">
          <div class="section-title">
            <span>🔍</span>
            <span>查询IP地址</span>
          </div>
          
          <input type="text" class="ip-input" id="ipInput" placeholder="输入IP地址，如：8.8.8.8">
          
          <div class="action-buttons">
            <button class="btn" id="lookupBtn" onclick="IpLookupTool.lookup()">查询</button>
            <button class="btn btn-secondary" onclick="IpLookupTool.lookupMyIp()">查询我的IP</button>
          </div>
          
          <div id="resultArea">
            <div class="result-placeholder">输入IP地址后点击查询</div>
          </div>
        </div>
        
        <div class="ip-section">
          <div class="section-title">
            <span>📚</span>
            <span>查询历史</span>
          </div>
          <div class="history-list" id="historyList"></div>
        </div>
      </div>
    `;
  }
  
  static async getMyIp() {
    try {
      const response = await fetch('https://api.ipify.org?format=json');
      const data = await response.json();
      return data.ip;
    } catch {
      return '获取失败';
    }
  }
  
  static async lookupIp(ip) {
    try {
      const response = await fetch(`http://ip-api.com/json/${ip}?lang=zh-CN`);
      const data = await response.json();
      return data;
    } catch (error) {
      return { status: 'fail', message: error.message };
    }
  }
  
  static async lookup() {
    const ip = document.getElementById('ipInput').value.trim();
    const btn = document.getElementById('lookupBtn');
    const resultArea = document.getElementById('resultArea');
    
    if (!ip) {
      alert('请输入IP地址');
      return;
    }
    
    btn.disabled = true;
    btn.innerHTML = '<span class="loading">查询中</span>';
    resultArea.innerHTML = '<div class="result-placeholder">正在查询...</div>';
    
    const data = await IpLookupTool.lookupIp(ip);
    
    if (data.status === 'success') {
      resultArea.innerHTML = `
        <div class="result-grid">
          <div class="result-item">
            <div class="result-item-label">IP地址</div>
            <div class="result-item-value">${data.query}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">国家</div>
            <div class="result-item-value">${data.country} ${data.countryCode}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">地区</div>
            <div class="result-item-value">${data.regionName}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">城市</div>
            <div class="result-item-value">${data.city}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">运营商</div>
            <div class="result-item-value">${data.isp}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">时区</div>
            <div class="result-item-value">${data.timezone}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">经纬度</div>
            <div class="result-item-value">${data.lat}, ${data.lon}</div>
          </div>
          <div class="result-item">
            <div class="result-item-label">邮编</div>
            <div class="result-item-value">${data.zip || '-'}</div>
          </div>
        </div>
      `;
      IpLookupTool.addToHistory(ip, `${data.country} ${data.city}`);
    } else {
      resultArea.innerHTML = `<div class="result-placeholder" style="color: #e74c3c;">查询失败: ${data.message}</div>`;
    }
    
    btn.disabled = false;
    btn.textContent = '查询';
  }
  
  static async lookupMyIp() {
    const ip = await IpLookupTool.getMyIp();
    document.getElementById('ipInput').value = ip;
    IpLookupTool.lookup();
  }
  
  static addToHistory(ip, location) {
    let history = JSON.parse(localStorage.getItem('ipLookupHistory') || '[]');
    history = history.filter(h => h.ip !== ip);
    history.unshift({ ip, location, time: new Date().toLocaleString() });
    if (history.length > 10) history = history.slice(0, 10);
    localStorage.setItem('ipLookupHistory', JSON.stringify(history));
    IpLookupTool.renderHistory();
  }
  
  static renderHistory() {
    const historyList = document.getElementById('historyList');
    if (!historyList) return;
    
    const history = JSON.parse(localStorage.getItem('ipLookupHistory') || '[]');
    
    if (history.length === 0) {
      historyList.innerHTML = '<div style="text-align: center; color: var(--text-muted); padding: 20px; font-size: 11px;">暂无历史记录</div>';
      return;
    }
    
    historyList.innerHTML = history.map(item => `
      <div class="history-item" onclick="IpLookupTool.selectHistory('${item.ip}')">
        <span class="history-ip">${item.ip}</span>
        <span class="history-location">${item.location}</span>
      </div>
    `).join('');
  }
  
  static selectHistory(ip) {
    document.getElementById('ipInput').value = ip;
    IpLookupTool.lookup();
  }
  
  async init() {
    IpLookupTool.renderHistory();
    const ip = await IpLookupTool.getMyIp();
    document.getElementById('myIp').textContent = ip;
  }
}

ToolsRegistry.register(new IpLookupTool());
