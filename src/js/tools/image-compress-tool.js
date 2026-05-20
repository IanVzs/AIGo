class ImageCompressTool extends BaseTool {
  constructor() {
    super({
      id: 'image-compress',
      title: '图片压缩',
      description: '压缩图片大小，支持调整尺寸和质量',
      category: '图像处理',
      icon: '🖼️',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .image-compress-container { display: grid; gap: 12px; }
        .compress-section { background: var(--bg-tertiary); border-radius: 6px; padding: 12px; }
        .section-title { font-size: 12px; font-weight: 600; color: var(--text-primary); margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
        .upload-area { border: 2px dashed var(--border-color); border-radius: 6px; padding: 30px; text-align: center; cursor: pointer; transition: border-color 0.3s ease, background-color 0.3s ease; background: var(--bg-secondary); }
        .upload-area:hover { border-color: var(--accent-primary); }
        .upload-icon { font-size: 40px; margin-bottom: 10px; opacity: 0.5; }
        .upload-text { font-size: 13px; color: var(--text-secondary); }
        .options-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; margin: 10px 0; }
        .option-group { display: flex; flex-direction: column; gap: 4px; }
        .option-label { font-size: 11px; color: var(--text-secondary); font-weight: 500; }
        .option-input { padding: 6px 8px; font-size: 11px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); }
        .quality-slider { width: 100%; cursor: pointer; }
        .btn { padding: 10px 20px; font-size: 12px; font-weight: 500; border: none; border-radius: 4px; cursor: pointer; background: var(--accent-primary); color: white; transition: background-color 0.2s, opacity 0.2s; }
        .btn:hover { background: var(--accent-secondary); }
        .btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .btn-secondary { background: var(--bg-secondary); border: 1px solid var(--border-color); color: var(--text-secondary); }
        .btn-secondary:hover { border-color: var(--accent-primary); color: var(--accent-primary); }
        .action-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
        .preview-container { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 10px; }
        .preview-box { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 4px; padding: 10px; text-align: center; }
        .preview-label { font-size: 11px; color: var(--text-muted); margin-bottom: 8px; }
        .preview-image { max-width: 100%; max-height: 150px; border-radius: 4px; }
        .preview-info { margin-top: 8px; font-size: 11px; color: var(--text-secondary); }
        .preview-size { font-weight: 600; color: var(--accent-primary); }
        .compression-rate { background: linear-gradient(135deg, #27ae60, #2ecc71); color: white; padding: 8px 16px; border-radius: 4px; font-size: 12px; font-weight: 500; text-align: center; margin-top: 10px; }
        .placeholder-text { color: var(--text-muted); font-size: 12px; padding: 40px 20px; }
      </style>
      
      <div class="image-compress-container">
        <div class="compress-section">
          <div class="section-title"><span>📤</span><span>上传图片</span></div>
          <div class="upload-area" id="uploadArea" onclick="document.getElementById('imageInput').click()">
            <div class="upload-icon">🖼️</div>
            <div class="upload-text">点击或拖拽图片到此处</div>
          </div>
          <input type="file" id="imageInput" accept="image/*" style="display: none;" onchange="ImageCompressTool.handleFile(this.files[0])">
        </div>
        
        <div class="compress-section">
          <div class="section-title"><span>⚙️</span><span>压缩选项</span></div>
          <div class="options-grid">
            <div class="option-group">
              <label class="option-label">图片质量: <span id="qualityValue">80</span>%</label>
              <input type="range" class="quality-slider" id="quality" min="10" max="100" value="80" oninput="document.getElementById('qualityValue').textContent = this.value">
            </div>
            <div class="option-group">
              <label class="option-label">最大宽度 (px)</label>
              <input type="number" class="option-input" id="maxWidth" placeholder="不限制">
            </div>
            <div class="option-group">
              <label class="option-label">最大高度 (px)</label>
              <input type="number" class="option-input" id="maxHeight" placeholder="不限制">
            </div>
            <div class="option-group">
              <label class="option-label">输出格式</label>
              <select class="option-input" id="outputFormat">
                <option value="auto">自动</option>
                <option value="image/jpeg">JPEG</option>
                <option value="image/png">PNG</option>
                <option value="image/webp">WebP</option>
              </select>
            </div>
          </div>
          <div class="action-buttons">
            <button class="btn" id="compressBtn" onclick="ImageCompressTool.compress()" disabled>压缩图片</button>
            <button class="btn btn-secondary" id="downloadBtn" onclick="ImageCompressTool.download()" disabled>下载图片</button>
          </div>
        </div>
        
        <div class="compress-section">
          <div class="section-title"><span>📊</span><span>压缩结果</span></div>
          <div class="preview-container">
            <div class="preview-box">
              <div class="preview-label">原始图片</div>
              <div class="placeholder-text" id="originalPreview">等待上传</div>
            </div>
            <div class="preview-box">
              <div class="preview-label">压缩后</div>
              <div class="placeholder-text" id="compressedPreview">等待压缩</div>
            </div>
          </div>
          <div id="compressionResult" style="display: none;"></div>
        </div>
      </div>
    `;
  }
  
  static originalFile = null;
  static originalSize = 0;
  static compressedBlob = null;
  
  static handleFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      alert('请选择图片文件');
      return;
    }
    ImageCompressTool.originalFile = file;
    ImageCompressTool.originalSize = file.size;
    ImageCompressTool.compressedBlob = null;
    
    const reader = new FileReader();
    reader.onload = function(e) {
      document.getElementById('originalPreview').innerHTML = `<img class="preview-image" src="${e.target.result}" alt="原图"><div class="preview-info">大小: <span class="preview-size">${ImageCompressTool.formatSize(file.size)}</span></div>`;
      document.getElementById('compressedPreview').innerHTML = '<div class="placeholder-text">点击压缩按钮</div>';
      document.getElementById('compressionResult').style.display = 'none';
    };
    reader.readAsDataURL(file);
    document.getElementById('compressBtn').disabled = false;
    document.getElementById('downloadBtn').disabled = true;
  }
  
  static compress() {
    const file = ImageCompressTool.originalFile;
    if (!file) return;
    
    const quality = parseInt(document.getElementById('quality').value) / 100;
    const maxWidth = parseInt(document.getElementById('maxWidth').value) || null;
    const maxHeight = parseInt(document.getElementById('maxHeight').value) || null;
    let outputFormat = document.getElementById('outputFormat').value;
    if (outputFormat === 'auto') outputFormat = file.type;
    
    const reader = new FileReader();
    reader.onload = function(e) {
      const img = new Image();
      img.onload = function() {
        let width = img.width;
        let height = img.height;
        if (maxWidth && width > maxWidth) { height = (height * maxWidth) / width; width = maxWidth; }
        if (maxHeight && height > maxHeight) { width = (width * maxHeight) / height; height = maxHeight; }
        
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        
        canvas.toBlob(function(blob) {
          ImageCompressTool.compressedBlob = blob;
          const url = URL.createObjectURL(blob);
          document.getElementById('compressedPreview').innerHTML = `<img class="preview-image" src="${url}" alt="压缩后"><div class="preview-info">大小: <span class="preview-size">${ImageCompressTool.formatSize(blob.size)}</span></div>`;
          const savedSize = ImageCompressTool.originalSize - blob.size;
          const savedPercent = ((savedSize / ImageCompressTool.originalSize) * 100).toFixed(1);
          document.getElementById('compressionResult').innerHTML = `<div class="compression-rate">压缩率: ${savedPercent}% | 节省: ${ImageCompressTool.formatSize(savedSize)}</div>`;
          document.getElementById('compressionResult').style.display = 'block';
          document.getElementById('downloadBtn').disabled = false;
        }, outputFormat, quality);
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  }
  
  static download() {
    if (!ImageCompressTool.compressedBlob) return;
    const link = document.createElement('a');
    link.download = 'compressed_' + Date.now() + '.jpg';
    link.href = URL.createObjectURL(ImageCompressTool.compressedBlob);
    link.click();
  }
  
  static formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }
  
  init() {
    const uploadArea = document.getElementById('uploadArea');
    if (uploadArea) {
      uploadArea.addEventListener('dragover', e => { e.preventDefault(); uploadArea.style.borderColor = 'var(--accent-primary)'; });
      uploadArea.addEventListener('dragleave', e => { e.preventDefault(); uploadArea.style.borderColor = ''; });
      uploadArea.addEventListener('drop', e => { e.preventDefault(); uploadArea.style.borderColor = ''; if (e.dataTransfer.files[0]) ImageCompressTool.handleFile(e.dataTransfer.files[0]); });
    }
  }
}

ToolsRegistry.register(new ImageCompressTool());
