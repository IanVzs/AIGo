class AvatarGeneratorTool extends BaseTool {
  constructor() {
    super({
      id: 'avatar-generator',
      title: '头像生成器',
      description: '生成个性化头像，支持多种风格',
      category: '图像处理',
      icon: '👤',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  renderUI() {
    return `
      <style>
        .avatar-container { display: grid; gap: 12px; }
        .avatar-section { background: var(--bg-tertiary); border-radius: 6px; padding: 12px; }
        .section-title { font-size: 12px; font-weight: 600; color: var(--text-primary); margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
        .options-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: 10px; margin: 10px 0; }
        .option-group { display: flex; flex-direction: column; gap: 4px; }
        .option-label { font-size: 11px; color: var(--text-secondary); font-weight: 500; }
        .option-input { padding: 6px 8px; font-size: 11px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); }
        .option-input:focus { outline: none; border-color: var(--accent-primary); }
        .style-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(80px, 1fr)); gap: 8px; }
        .style-item { padding: 8px; border: 2px solid var(--border-color); border-radius: 6px; cursor: pointer; text-align: center; transition: background-color 0.2s, border-color 0.2s; background: var(--bg-secondary); }
        .style-item:hover { border-color: var(--accent-primary); }
        .style-item.active { border-color: var(--accent-primary); background: rgba(52, 152, 219, 0.1); }
        .style-icon { font-size: 24px; margin-bottom: 4px; }
        .style-name { font-size: 10px; color: var(--text-secondary); }
        .btn { padding: 10px 20px; font-size: 12px; font-weight: 500; border: none; border-radius: 4px; cursor: pointer; background: var(--accent-primary); color: white; transition: background-color 0.2s, border-color 0.2s; }
        .btn:hover { background: var(--accent-secondary); }
        .btn-secondary { background: var(--bg-secondary); border: 1px solid var(--border-color); color: var(--text-secondary); }
        .btn-secondary:hover { border-color: var(--accent-primary); color: var(--accent-primary); }
        .action-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
        .avatar-preview { display: flex; flex-direction: column; align-items: center; padding: 20px; }
        .avatar-canvas { border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); }
        .avatar-sizes { display: flex; gap: 10px; margin-top: 15px; }
        .size-item { text-align: center; }
        .size-label { font-size: 10px; color: var(--text-muted); margin-top: 4px; }
        .color-picker-group { display: flex; gap: 8px; align-items: center; }
        .color-picker { width: 40px; height: 30px; border: none; border-radius: 4px; cursor: pointer; }
        .color-presets { display: flex; gap: 4px; flex-wrap: wrap; }
        .color-preset { width: 24px; height: 24px; border-radius: 4px; cursor: pointer; border: 2px solid transparent; transition: background-color 0.2s, border-color 0.2s; }
        .color-preset:hover { transform: scale(1.1); }
        .color-preset.active { border-color: var(--text-primary); }
      </style>
      
      <div class="avatar-container">
        <div class="avatar-section">
          <div class="section-title"><span>🎨</span><span>头像风格</span></div>
          <div class="style-grid">
            <div class="style-item active" onclick="AvatarGeneratorTool.setStyle('initials')" id="style-initials">
              <div class="style-icon">🔤</div>
              <div class="style-name">首字母</div>
            </div>
            <div class="style-item" onclick="AvatarGeneratorTool.setStyle('pixel')" id="style-pixel">
              <div class="style-icon">🎮</div>
              <div class="style-name">像素风</div>
            </div>
            <div class="style-item" onclick="AvatarGeneratorTool.setStyle('gradient')" id="style-gradient">
              <div class="style-icon">🌈</div>
              <div class="style-name">渐变</div>
            </div>
            <div class="style-item" onclick="AvatarGeneratorTool.setStyle('pattern')" id="style-pattern">
              <div class="style-icon">🔲</div>
              <div class="style-name">图案</div>
            </div>
          </div>
        </div>
        
        <div class="avatar-section">
          <div class="section-title"><span>⚙️</span><span>配置选项</span></div>
          <div class="options-grid">
            <div class="option-group">
              <label class="option-label">文字内容</label>
              <input type="text" class="option-input" id="avatarText" placeholder="输入文字或名字" value="AB">
            </div>
            <div class="option-group">
              <label class="option-label">尺寸 (px)</label>
              <select class="option-input" id="avatarSize">
                <option value="64">64x64</option>
                <option value="128" selected>128x128</option>
                <option value="256">256x256</option>
                <option value="512">512x512</option>
              </select>
            </div>
            <div class="option-group">
              <label class="option-label">形状</label>
              <select class="option-input" id="avatarShape">
                <option value="circle">圆形</option>
                <option value="square">方形</option>
                <option value="rounded">圆角</option>
              </select>
            </div>
            <div class="option-group">
              <label class="option-label">背景色</label>
              <div class="color-picker-group">
                <input type="color" class="color-picker" id="bgColor" value="#3498db">
                <div class="color-presets">
                  <div class="color-preset" style="background: #3498db" onclick="AvatarGeneratorTool.setBgColor('#3498db')"></div>
                  <div class="color-preset" style="background: #e74c3c" onclick="AvatarGeneratorTool.setBgColor('#e74c3c')"></div>
                  <div class="color-preset" style="background: #2ecc71" onclick="AvatarGeneratorTool.setBgColor('#2ecc71')"></div>
                  <div class="color-preset" style="background: #9b59b6" onclick="AvatarGeneratorTool.setBgColor('#9b59b6')"></div>
                  <div class="color-preset" style="background: #f39c12" onclick="AvatarGeneratorTool.setBgColor('#f39c12')"></div>
                </div>
              </div>
            </div>
            <div class="option-group">
              <label class="option-label">文字颜色</label>
              <input type="color" class="color-picker" id="textColor" value="#ffffff">
            </div>
          </div>
          <div class="action-buttons">
            <button class="btn" onclick="AvatarGeneratorTool.generate()">生成头像</button>
            <button class="btn btn-secondary" onclick="AvatarGeneratorTool.randomize()">随机生成</button>
            <button class="btn btn-secondary" onclick="AvatarGeneratorTool.download()">下载头像</button>
          </div>
        </div>
        
        <div class="avatar-section">
          <div class="section-title"><span>🖼️</span><span>预览</span></div>
          <div class="avatar-preview">
            <canvas class="avatar-canvas" id="avatarCanvas" width="128" height="128"></canvas>
            <div class="avatar-sizes" id="avatarSizes"></div>
          </div>
        </div>
      </div>
    `;
  }
  
  static currentStyle = 'initials';
  
  static setStyle(style) {
    document.querySelectorAll('.style-item').forEach(el => el.classList.remove('active'));
    document.getElementById('style-' + style).classList.add('active');
    AvatarGeneratorTool.currentStyle = style;
    AvatarGeneratorTool.generate();
  }
  
  static setBgColor(color) {
    document.getElementById('bgColor').value = color;
    document.querySelectorAll('.color-preset').forEach(el => el.classList.remove('active'));
    event.target.classList.add('active');
    AvatarGeneratorTool.generate();
  }
  
  static generate() {
    const canvas = document.getElementById('avatarCanvas');
    const ctx = canvas.getContext('2d');
    const size = parseInt(document.getElementById('avatarSize').value);
    const text = document.getElementById('avatarText').value || 'AB';
    const bgColor = document.getElementById('bgColor').value;
    const textColor = document.getElementById('textColor').value;
    const shape = document.getElementById('avatarShape').value;
    
    canvas.width = size;
    canvas.height = size;
    
    ctx.clearRect(0, 0, size, size);
    
    if (shape === 'circle') {
      ctx.beginPath();
      ctx.arc(size/2, size/2, size/2, 0, Math.PI * 2);
      ctx.clip();
    } else if (shape === 'rounded') {
      const radius = size * 0.15;
      ctx.beginPath();
      ctx.moveTo(radius, 0);
      ctx.lineTo(size - radius, 0);
      ctx.quadraticCurveTo(size, 0, size, radius);
      ctx.lineTo(size, size - radius);
      ctx.quadraticCurveTo(size, size, size - radius, size);
      ctx.lineTo(radius, size);
      ctx.quadraticCurveTo(0, size, 0, size - radius);
      ctx.lineTo(0, radius);
      ctx.quadraticCurveTo(0, 0, radius, 0);
      ctx.clip();
    }
    
    switch (AvatarGeneratorTool.currentStyle) {
      case 'initials':
        AvatarGeneratorTool.drawInitials(ctx, size, text, bgColor, textColor);
        break;
      case 'pixel':
        AvatarGeneratorTool.drawPixel(ctx, size, text, bgColor, textColor);
        break;
      case 'gradient':
        AvatarGeneratorTool.drawGradient(ctx, size, text, textColor);
        break;
      case 'pattern':
        AvatarGeneratorTool.drawPattern(ctx, size, text, bgColor, textColor);
        break;
    }
    
    AvatarGeneratorTool.updateSizes();
  }
  
  static drawInitials(ctx, size, text, bgColor, textColor) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, size, size);
    
    const displayText = text.substring(0, 2).toUpperCase();
    const fontSize = size * 0.4;
    ctx.font = `bold ${fontSize}px Arial, sans-serif`;
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(displayText, size/2, size/2);
  }
  
  static drawPixel(ctx, size, text, bgColor, textColor) {
    const pixelSize = size / 8;
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, size, size);
    
    const seed = text.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    const colors = [bgColor, textColor, AvatarGeneratorTool.lightenColor(bgColor, 20)];
    
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const rand = (seed * (x + 1) * (y + 1)) % 3;
        if (rand > 0) {
          ctx.fillStyle = colors[rand];
          ctx.fillRect(x * pixelSize, y * pixelSize, pixelSize, pixelSize);
        }
      }
    }
  }
  
  static drawGradient(ctx, size, text, textColor) {
    const gradient = ctx.createLinearGradient(0, 0, size, size);
    const hue1 = Math.random() * 360;
    const hue2 = (hue1 + 60) % 360;
    gradient.addColorStop(0, `hsl(${hue1}, 70%, 60%)`);
    gradient.addColorStop(1, `hsl(${hue2}, 70%, 60%)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    
    const displayText = text.substring(0, 2).toUpperCase();
    const fontSize = size * 0.4;
    ctx.font = `bold ${fontSize}px Arial, sans-serif`;
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(displayText, size/2, size/2);
  }
  
  static drawPattern(ctx, size, text, bgColor, textColor) {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, size, size);
    
    const patterns = ['circles', 'squares', 'triangles'];
    const pattern = patterns[Math.floor(Math.random() * patterns.length)];
    
    ctx.fillStyle = textColor + '30';
    
    if (pattern === 'circles') {
      for (let i = 0; i < 5; i++) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const r = size * 0.1 + Math.random() * size * 0.15;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (pattern === 'squares') {
      for (let i = 0; i < 6; i++) {
        const s = size * 0.1 + Math.random() * size * 0.15;
        const x = Math.random() * size;
        const y = Math.random() * size;
        ctx.fillRect(x, y, s, s);
      }
    } else {
      for (let i = 0; i < 5; i++) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const s = size * 0.1 + Math.random() * size * 0.15;
        ctx.beginPath();
        ctx.moveTo(x, y - s);
        ctx.lineTo(x + s, y + s);
        ctx.lineTo(x - s, y + s);
        ctx.closePath();
        ctx.fill();
      }
    }
    
    const displayText = text.substring(0, 2).toUpperCase();
    const fontSize = size * 0.4;
    ctx.font = `bold ${fontSize}px Arial, sans-serif`;
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(displayText, size/2, size/2);
  }
  
  static lightenColor(color, percent) {
    const num = parseInt(color.replace('#', ''), 16);
    const amt = Math.round(2.55 * percent);
    const R = (num >> 16) + amt;
    const G = (num >> 8 & 0x00FF) + amt;
    const B = (num & 0x0000FF) + amt;
    return '#' + (0x1000000 + (R < 255 ? R < 1 ? 0 : R : 255) * 0x10000 + (G < 255 ? G < 1 ? 0 : G : 255) * 0x100 + (B < 255 ? B < 1 ? 0 : B : 255)).toString(16).slice(1);
  }
  
  static randomize() {
    const colors = ['#3498db', '#e74c3c', '#2ecc71', '#9b59b6', '#f39c12', '#1abc9c', '#e67e22', '#34495e'];
    document.getElementById('bgColor').value = colors[Math.floor(Math.random() * colors.length)];
    document.getElementById('textColor').value = Math.random() > 0.5 ? '#ffffff' : '#000000';
    const styles = ['initials', 'pixel', 'gradient', 'pattern'];
    AvatarGeneratorTool.setStyle(styles[Math.floor(Math.random() * styles.length)]);
  }
  
  static updateSizes() {
    const sizes = [32, 64, 128];
    const container = document.getElementById('avatarSizes');
    container.innerHTML = sizes.map(s => `
      <div class="size-item">
        <canvas width="${s}" height="${s}" style="width: ${s}px; height: ${s}px; border-radius: 4px;"></canvas>
        <div class="size-label">${s}x${s}</div>
      </div>
    `).join('');
    
    const mainCanvas = document.getElementById('avatarCanvas');
    sizes.forEach((s, i) => {
      const canvas = container.querySelectorAll('canvas')[i];
      const ctx = canvas.getContext('2d');
      ctx.drawImage(mainCanvas, 0, 0, s, s);
    });
  }
  
  static download() {
    const canvas = document.getElementById('avatarCanvas');
    const link = document.createElement('a');
    link.download = 'avatar_' + Date.now() + '.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  }
  
  init() {
    AvatarGeneratorTool.generate();
  }
}

ToolsRegistry.register(new AvatarGeneratorTool());
