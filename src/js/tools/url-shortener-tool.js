class UrlShortenerTool extends BaseTool {
  constructor() {
    super({
      id: 'url-shortener',
      title: '短链接生成',
      description: '将长链接转换为短链接',
      category: '网络工具',
      icon: '🔗',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .url-shortener-container { display: grid; gap: 12px; }
        .url-section { background: var(--bg-tertiary); border-radius: 6px; padding: 12px; }
        .section-title { font-size: 12px; font-weight: 600; color: var(--text-primary); margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
        .url-input { width: 100%; padding: 10px 12px; font-size: 12px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); font-family: inherit; }
        .url-input:focus { outline: none; border-color: var(--accent-primary); }
        .service-select { width: 100%; padding: 8px 12px; font-size: 12px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); cursor: pointer; }
        .btn { padding: 10px 20px; font-size: 12px; font-weight: 500; border: none; border-radius: 4px; cursor: pointer; background: var(--accent-primary); color: white; transition: background-color 0.2s, opacity 0.2s; }
        .btn:hover { background: var(--accent-secondary); }
        .btn:disabled { opacity: 0.6; cursor: not-allowed; }
        .btn-secondary { background: var(--bg-secondary); border: 1px solid var(--border-color); color: var(--text-secondary); }
        .btn-secondary:hover { border-color: var(--accent-primary); color: var(--accent-primary); }
        .action-buttons { display: flex; gap: 8px; margin-top: 10px; }
        .result-area { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 4px; padding: 12px; margin-top: 10px; }
        .result-label { font-size: 11px; color: var(--text-muted); margin-bottom: 6px; }
        .result-content { font-size: 14px; color: var(--accent-primary); word-break: break-all; font-family: var(--font-mono); }
        .result-placeholder { text-align: center; color: var(--text-muted); font-size: 12px; padding: 20px; }
        .loading { display: inline-flex; align-items: center; gap: 6px; }
        .loading::after { content: ''; width: 12px; height: 12px; border: 2px solid transparent; border-top-color: white; border-radius: 50%; animation: spin 0.8s linear infinite; }
        @keyframes spin { to { transform: rotate(360deg); } }
        .history-section { margin-top: 10px; }
        .history-list { max-height: 150px; overflow-y: auto; }
        .history-item { display: flex; justify-content: space-between; align-items: center; padding: 8px; background: var(--bg-secondary); border-radius: 4px; margin-bottom: 4px; font-size: 11px; }
        .history-item:hover { background: var(--bg-primary); }
        .history-original { color: var(--text-muted); max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .history-short { color: var(--accent-primary); max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .history-btn { padding: 2px 8px; font-size: 10px; background: var(--accent-primary); color: white; border: none; border-radius: 3px; cursor: pointer; }
        .service-note { font-size: 10px; color: var(--text-muted); margin-top: 4px; }
      </style>
      
      <div class="url-shortener-container">
        <div class="url-section">
          <div class="section-title">
            <span>🔗</span>
            <span>输入长链接</span>
          </div>
          
          <input type="url" class="url-input" id="longUrl" placeholder="https://example.com/very/long/url/with/many/parameters">
          
          <div style="margin-top: 10px;">
            <label class="section-title" style="font-size: 11px;">
              <span>⚙️</span>
              <span>选择短链接服务</span>
            </label>
            <select class="service-select" id="shortenService">
              <option value="tinyurl">TinyURL</option>
            </select>
            <div class="service-note">TinyURL 支持跨域请求，可直接使用</div>
          </div>
          
          <div class="action-buttons">
            <button class="btn" id="shortenBtn" onclick="UrlShortenerTool.shorten()">生成短链接</button>
          </div>
          
          <div class="result-area" id="resultArea">
            <div class="result-placeholder">输入长链接后点击生成</div>
          </div>
          
          <div class="action-buttons" id="resultActions" style="display: none;">
            <button class="btn btn-secondary" onclick="UrlShortenerTool.copy()">复制短链接</button>
            <button class="btn btn-secondary" onclick="UrlShortenerTool.open()">打开链接</button>
          </div>
        </div>
        
        <div class="url-section">
          <div class="section-title">
            <span>📚</span>
            <span>历史记录</span>
          </div>
          <div class="history-list" id="historyList"></div>
        </div>
      </div>
    `;
  }
  
  static currentResult = '';
  
  static async shorten() {
    const longUrl = document.getElementById('longUrl').value.trim();
    const service = document.getElementById('shortenService').value;
    const btn = document.getElementById('shortenBtn');
    const resultArea = document.getElementById('resultArea');
    
    if (!longUrl) {
      alert('请输入长链接');
      return;
    }
    
    if (!longUrl.startsWith('http://') && !longUrl.startsWith('https://')) {
      alert('请输入有效的URL（以http://或https://开头）');
      return;
    }
    
    btn.disabled = true;
    btn.innerHTML = '<span class="loading">生成中</span>';
    resultArea.innerHTML = '<div class="result-placeholder">正在生成短链接...</div>';
    
    try {
      let shortUrl = '';
      
      if (service === 'tinyurl') {
        const response = await fetch(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(longUrl)}`);
        if (!response.ok) {
          throw new Error('请求失败');
        }
        shortUrl = await response.text();
      }
      
      if (shortUrl && shortUrl.startsWith('http')) {
        UrlShortenerTool.currentResult = shortUrl;
        resultArea.innerHTML = `
          <div class="result-label">短链接</div>
          <div class="result-content">${shortUrl}</div>
        `;
        document.getElementById('resultActions').style.display = 'flex';
        UrlShortenerTool.addToHistory(longUrl, shortUrl);
      } else {
        throw new Error('生成失败：返回结果无效');
      }
    } catch (error) {
      console.error('Short URL error:', error);
      resultArea.innerHTML = `
        <div class="result-label" style="color: #e74c3c;">生成失败</div>
        <div class="result-content">${error.message || '请检查网络连接或尝试其他服务'}</div>
      `;
      document.getElementById('resultActions').style.display = 'none';
    }
    
    btn.disabled = false;
    btn.textContent = '生成短链接';
  }
  
  static copy() {
    if (!UrlShortenerTool.currentResult) return;
    
    navigator.clipboard.writeText(UrlShortenerTool.currentResult).then(() => {
      const toast = document.createElement('div');
      toast.textContent = '已复制到剪贴板';
      toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--accent-primary);color:white;padding:8px 16px;border-radius:4px;font-size:12px;z-index:9999;';
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), 1500);
    }).catch(() => {
      alert('复制失败');
    });
  }
  
  static open() {
    if (UrlShortenerTool.currentResult) {
      window.open(UrlShortenerTool.currentResult, '_blank');
    }
  }
  
  static addToHistory(longUrl, shortUrl) {
    let history = JSON.parse(localStorage.getItem('urlShortenerHistory') || '[]');
    history.unshift({ longUrl, shortUrl, time: new Date().toLocaleString() });
    if (history.length > 10) history = history.slice(0, 10);
    localStorage.setItem('urlShortenerHistory', JSON.stringify(history));
    UrlShortenerTool.renderHistory();
  }
  
  static renderHistory() {
    const historyList = document.getElementById('historyList');
    const history = JSON.parse(localStorage.getItem('urlShortenerHistory') || '[]');
    
    if (history.length === 0) {
      historyList.innerHTML = '<div style="text-align: center; color: var(--text-muted); padding: 20px; font-size: 11px;">暂无历史记录</div>';
      return;
    }
    
    historyList.innerHTML = history.map((item, index) => `
      <div class="history-item">
        <span class="history-original" title="${item.longUrl}">${item.longUrl}</span>
        <span>→</span>
        <span class="history-short" title="${item.shortUrl}">${item.shortUrl}</span>
        <button class="history-btn" onclick="UrlShortenerTool.copyHistory(${index})">复制</button>
      </div>
    `).join('');
  }
  
  static copyHistory(index) {
    const history = JSON.parse(localStorage.getItem('urlShortenerHistory') || '[]');
    if (history[index]) {
      navigator.clipboard.writeText(history[index].shortUrl).then(() => {
        const toast = document.createElement('div');
        toast.textContent = '已复制到剪贴板';
        toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--accent-primary);color:white;padding:8px 16px;border-radius:4px;font-size:12px;z-index:9999;';
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 1500);
      });
    }
  }
  
  init() {
    UrlShortenerTool.renderHistory();
  }
}

ToolsRegistry.register(new UrlShortenerTool());
