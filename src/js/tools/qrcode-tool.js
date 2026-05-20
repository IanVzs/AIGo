class QrCodeTool extends BaseTool {
  constructor() {
    super({
      id: 'qrcode',
      title: '二维码工具',
      description: '生成和解析二维码',
      category: '图像处理',
      icon: '📱',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .qrcode-container { display: grid; gap: 12px; }
        .qrcode-section { background: var(--bg-tertiary); border-radius: 6px; padding: 12px; }
        .section-title { font-size: 12px; font-weight: 600; color: var(--text-primary); margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
        .tab-buttons { display: flex; gap: 4px; margin-bottom: 10px; }
        .tab-btn { padding: 6px 14px; font-size: 11px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-secondary); cursor: pointer; transition: background-color 0.2s, color 0.2s, border-color 0.2s; }
        .tab-btn.active { background: var(--accent-primary); border-color: var(--accent-primary); color: white; }
        .qrcode-textarea { width: 100%; min-height: 80px; padding: 8px; font-size: 12px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); resize: vertical; font-family: inherit; }
        .qrcode-textarea:focus { outline: none; border-color: var(--accent-primary); }
        .options-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: 10px; margin: 10px 0; }
        .option-group { display: flex; flex-direction: column; gap: 4px; }
        .option-label { font-size: 11px; color: var(--text-secondary); font-weight: 500; }
        .option-input { padding: 6px 8px; font-size: 11px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); }
        .option-input:focus { outline: none; border-color: var(--accent-primary); }
        .color-input { width: 100%; height: 32px; padding: 2px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); cursor: pointer; }
        .btn { padding: 8px 16px; font-size: 12px; font-weight: 500; border: none; border-radius: 4px; cursor: pointer; background: var(--accent-primary); color: white; transition: background-color 0.2s, color 0.2s, border-color 0.2s; }
        .btn:hover { background: var(--accent-secondary); }
        .btn-secondary { background: var(--bg-secondary); border: 1px solid var(--border-color); color: var(--text-secondary); }
        .btn-secondary:hover { border-color: var(--accent-primary); color: var(--accent-primary); }
        .action-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
        .qrcode-result { display: flex; justify-content: center; align-items: center; min-height: 200px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 4px; padding: 20px; }
        .qrcode-result canvas { max-width: 100%; border-radius: 4px; }
        .qrcode-result img { max-width: 100%; border-radius: 4px; }
        .qrcode-placeholder { text-align: center; color: var(--text-muted); font-size: 12px; }
        .qrcode-placeholder-icon { font-size: 48px; margin-bottom: 8px; opacity: 0.3; }
        .upload-area { border: 2px dashed var(--border-color); border-radius: 6px; padding: 30px; text-align: center; cursor: pointer; transition: border-color 0.3s ease, background-color 0.3s ease; background: var(--bg-secondary); }
        .upload-area:hover { border-color: var(--accent-primary); }
        .upload-icon { font-size: 40px; margin-bottom: 10px; opacity: 0.5; }
        .upload-text { font-size: 13px; color: var(--text-secondary); }
        .preview-area { display: none; text-align: center; }
        .preview-area.active { display: block; }
        .preview-image { max-width: 100%; max-height: 200px; border-radius: 6px; border: 1px solid var(--border-color); }
        .result-area { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 4px; padding: 12px; min-height: 60px; margin-top: 10px; }
        .result-label { font-size: 11px; color: var(--text-muted); margin-bottom: 6px; }
        .result-content { font-size: 13px; color: var(--text-primary); word-break: break-all; line-height: 1.5; }
        .result-placeholder { text-align: center; color: var(--text-muted); font-size: 12px; padding: 20px; }
        .status-success { color: #27ae60; }
        .status-error { color: #e74c3c; }
      </style>
      
      <div class="qrcode-container">
        <div class="qrcode-section">
          <div class="tab-buttons">
            <button class="tab-btn active" onclick="QrCodeTool.setMode('generate')" id="qr-mode-generate">生成二维码</button>
            <button class="tab-btn" onclick="QrCodeTool.setMode('decode')" id="qr-mode-decode">解析二维码</button>
          </div>
          
          <div id="generatePanel">
            <div class="section-title"><span>📝</span><span>输入内容</span></div>
            <textarea class="qrcode-textarea" id="qrInput" placeholder="输入要生成二维码的内容，如网址、文本等"></textarea>
            
            <div class="options-grid">
              <div class="option-group">
                <label class="option-label">尺寸 (px)</label>
                <input type="number" class="option-input" id="qrSize" value="200" min="100" max="500">
              </div>
              <div class="option-group">
                <label class="option-label">前景色</label>
                <input type="color" class="color-input" id="qrDarkColor" value="#000000">
              </div>
              <div class="option-group">
                <label class="option-label">背景色</label>
                <input type="color" class="color-input" id="qrLightColor" value="#ffffff">
              </div>
            </div>
            
            <div class="action-buttons">
              <button class="btn" onclick="QrCodeTool.generate()">生成二维码</button>
              <button class="btn btn-secondary" onclick="QrCodeTool.download()">下载图片</button>
            </div>
            
            <div class="qrcode-result" id="qrResult" style="margin-top: 10px;">
              <div class="qrcode-placeholder">
                <div class="qrcode-placeholder-icon">📱</div>
                <div>输入内容后点击生成</div>
              </div>
            </div>
          </div>
          
          <div id="decodePanel" style="display: none;">
            <div class="section-title"><span>📤</span><span>上传图片</span></div>
            
            <div class="upload-area" id="uploadArea" onclick="document.getElementById('qrFileInput').click()">
              <div class="upload-icon">📷</div>
              <div class="upload-text">点击或拖拽图片到此处</div>
            </div>
            
            <input type="file" id="qrFileInput" accept="image/*" style="display: none;" onchange="QrCodeTool.handleFile(this.files[0])">
            
            <div class="preview-area" id="previewArea">
              <img class="preview-image" id="previewImage" src="" alt="预览">
              <div class="action-buttons" style="margin-top: 10px;">
                <button class="btn" onclick="QrCodeTool.decode()">解析二维码</button>
                <button class="btn btn-secondary" onclick="QrCodeTool.clearDecode()">重新选择</button>
              </div>
            </div>
            
            <div class="result-area" id="decodeResult">
              <div class="result-placeholder">上传图片后点击解析</div>
            </div>
            
            <div class="action-buttons" id="decodeActions" style="display: none; margin-top: 10px;">
              <button class="btn btn-secondary" onclick="QrCodeTool.copyResult()">复制结果</button>
              <button class="btn btn-secondary" onclick="QrCodeTool.openLink()">打开链接</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }
  
  static currentMode = 'generate';
  static currentFile = null;
  static currentResult = '';
  static currentQRCode = null;
  
  static setMode(mode) {
    document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));
    document.getElementById('qr-mode-' + mode).classList.add('active');
    document.getElementById('generatePanel').style.display = mode === 'generate' ? 'block' : 'none';
    document.getElementById('decodePanel').style.display = mode === 'decode' ? 'block' : 'none';
    QrCodeTool.currentMode = mode;
  }
  
  static generate() {
    const input = document.getElementById('qrInput').value.trim();
    const result = document.getElementById('qrResult');
    
    if (!input) {
      result.innerHTML = '<div class="qrcode-placeholder"><div class="qrcode-placeholder-icon">⚠️</div><div>请输入内容</div></div>';
      return;
    }
    
    const size = parseInt(document.getElementById('qrSize').value) || 200;
    const darkColor = document.getElementById('qrDarkColor').value;
    const lightColor = document.getElementById('qrLightColor').value;
    
    if (typeof QRCode === 'undefined') {
      result.innerHTML = '<div class="qrcode-placeholder"><div class="qrcode-placeholder-icon">❌</div><div>二维码库未加载，请刷新页面重试</div></div>';
      return;
    }
    
    result.innerHTML = '<div id="qrCodeDiv"></div>';
    
    setTimeout(() => {
      const qrDiv = document.getElementById('qrCodeDiv');
      if (!qrDiv) {
        result.innerHTML = '<div class="qrcode-placeholder"><div class="qrcode-placeholder-icon">❌</div><div>元素创建失败</div></div>';
        return;
      }
      
      try {
        if (QrCodeTool.currentQRCode) {
          QrCodeTool.currentQRCode.clear();
        }
        QrCodeTool.currentQRCode = new QRCode(qrDiv, {
          text: input,
          width: size,
          height: size,
          colorDark: darkColor,
          colorLight: lightColor,
          correctLevel: QRCode.CorrectLevel.M
        });
      } catch (e) {
        console.error('QRCode exception:', e);
        result.innerHTML = '<div class="qrcode-placeholder"><div class="qrcode-placeholder-icon">❌</div><div>生成异常: ' + QrCodeTool.escapeHtml(e.message) + '</div></div>';
      }
    }, 50);
  }
  
  static download() {
    const qrDiv = document.getElementById('qrCodeDiv');
    if (!qrDiv) {
      alert('请先生成二维码');
      return;
    }
    const canvas = qrDiv.querySelector('canvas');
    const img = qrDiv.querySelector('img');
    
    try {
      if (canvas) {
        const link = document.createElement('a');
        link.download = 'qrcode_' + Date.now() + '.png';
        link.href = canvas.toDataURL('image/png');
        link.click();
      } else if (img) {
        const link = document.createElement('a');
        link.download = 'qrcode_' + Date.now() + '.png';
        link.href = img.src;
        link.click();
      }
    } catch (e) {
      alert('下载失败: ' + e.message);
    }
  }
  
  static handleFile(file) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('请选择图片文件');
      return;
    }
    QrCodeTool.currentFile = file;
    const reader = new FileReader();
    reader.onload = function(e) {
      document.getElementById('previewImage').src = e.target.result;
      document.getElementById('uploadArea').style.display = 'none';
      document.getElementById('previewArea').classList.add('active');
    };
    reader.readAsDataURL(file);
  }
  
  static decode() {
    const file = QrCodeTool.currentFile;
    if (!file) {
      alert('请先选择图片');
      return;
    }
    
    const resultArea = document.getElementById('decodeResult');
    resultArea.innerHTML = '<div class="result-placeholder">解析中...</div>';
    
    if (typeof QRCode === 'undefined') {
      resultArea.innerHTML = '<div class="result-placeholder">解析库未加载，请刷新页面重试</div>';
      return;
    }
    
    const reader = new FileReader();
    reader.onload = function(e) {
      const img = new Image();
      img.onload = function() {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          
          if (typeof jsQR !== 'undefined') {
            const code = jsQR(imageData.data, imageData.width, imageData.height);
            
            if (code) {
              QrCodeTool.currentResult = code.data;
              resultArea.innerHTML = `<div class="result-label">解析成功</div><div class="result-content status-success">${QrCodeTool.escapeHtml(code.data)}</div>`;
              document.getElementById('decodeActions').style.display = 'flex';
            } else {
              resultArea.innerHTML = `<div class="result-label">解析失败</div><div class="result-content status-error">未能在图片中识别到二维码</div>`;
              document.getElementById('decodeActions').style.display = 'none';
            }
          } else {
            resultArea.innerHTML = `<div class="result-label">解析失败</div><div class="result-content status-error">解析库未加载，请刷新页面重试</div>`;
            document.getElementById('decodeActions').style.display = 'none';
          }
        } catch (e) {
          resultArea.innerHTML = `<div class="result-label">解析异常</div><div class="result-content status-error">${QrCodeTool.escapeHtml(e.message)}</div>`;
        }
      };
      img.onerror = function() {
        resultArea.innerHTML = `<div class="result-label">解析失败</div><div class="result-content status-error">图片加载失败</div>`;
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }
  
  static clearDecode() {
    QrCodeTool.currentFile = null;
    QrCodeTool.currentResult = '';
    document.getElementById('uploadArea').style.display = 'block';
    document.getElementById('previewArea').classList.remove('active');
    document.getElementById('decodeResult').innerHTML = '<div class="result-placeholder">上传图片后点击解析</div>';
    document.getElementById('decodeActions').style.display = 'none';
    document.getElementById('qrFileInput').value = '';
  }
  
  static copyResult() {
    if (!QrCodeTool.currentResult) return;
    navigator.clipboard.writeText(QrCodeTool.currentResult).then(() => {
      const toast = document.createElement('div');
      toast.textContent = '已复制到剪贴板';
      toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--accent-primary);color:white;padding:8px 16px;border-radius:4px;font-size:12px;z-index:9999;';
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), 1500);
    });
  }
  
  static openLink() {
    if (!QrCodeTool.currentResult) return;
    if (QrCodeTool.currentResult.startsWith('http://') || QrCodeTool.currentResult.startsWith('https://')) {
      window.open(QrCodeTool.currentResult, '_blank');
    } else {
      alert('内容不是有效的链接');
    }
  }
  
  static escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
  
  init() {
    const uploadArea = document.getElementById('uploadArea');
    if (uploadArea) {
      uploadArea.addEventListener('dragover', e => { e.preventDefault(); uploadArea.style.borderColor = 'var(--accent-primary)'; });
      uploadArea.addEventListener('dragleave', e => { e.preventDefault(); uploadArea.style.borderColor = ''; });
      uploadArea.addEventListener('drop', e => { e.preventDefault(); uploadArea.style.borderColor = ''; if (e.dataTransfer.files[0]) QrCodeTool.handleFile(e.dataTransfer.files[0]); });
    }
  }
}

ToolsRegistry.register(new QrCodeTool());
