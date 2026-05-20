class IdCardTool extends BaseTool {
  constructor() {
    super({
      id: 'id-card',
      title: '身份证工具',
      description: '身份证号生成、解析和验证',
      category: '生成器',
      icon: '🪪',
      render: () => this.renderUI(),
      onOpen: () => this.init()
    });
  }
  
  static provinces = {
    '11': '北京市', '12': '天津市', '13': '河北省', '14': '山西省', '15': '内蒙古自治区',
    '21': '辽宁省', '22': '吉林省', '23': '黑龙江省',
    '31': '上海市', '32': '江苏省', '33': '浙江省', '34': '安徽省', '35': '福建省', '36': '江西省', '37': '山东省',
    '41': '河南省', '42': '湖北省', '43': '湖南省', '44': '广东省', '45': '广西壮族自治区', '46': '海南省',
    '50': '重庆市', '51': '四川省', '52': '贵州省', '53': '云南省', '54': '西藏自治区',
    '61': '陕西省', '62': '甘肃省', '63': '青海省', '64': '宁夏回族自治区', '65': '新疆维吾尔自治区',
    '71': '台湾省', '81': '香港特别行政区', '82': '澳门特别行政区'
  };
  
  static weightFactors = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  static checkCodes = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
  
  renderUI() {
    const currentYear = new Date().getFullYear();
    const ageOptions = [];
    for (let age = 0; age <= 120; age++) {
      ageOptions.push(age);
    }
    
    return `
      <style>
        .idcard-container { display: grid; gap: 12px; }
        .idcard-section { background: var(--bg-tertiary); border-radius: 6px; padding: 12px; }
        .section-title { font-size: 12px; font-weight: 600; color: var(--text-primary); margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }
        .tab-buttons { display: flex; gap: 4px; margin-bottom: 10px; }
        .tab-btn { padding: 6px 14px; font-size: 11px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-secondary); cursor: pointer; transition: background-color 0.2s, color 0.2s, border-color 0.2s; }
        .tab-btn.active { background: var(--accent-primary); border-color: var(--accent-primary); color: white; }
        .options-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(80px, 1fr)); gap: 10px; margin: 10px 0; }
        .option-group { display: flex; flex-direction: column; gap: 4px; }
        .option-label { font-size: 11px; color: var(--text-secondary); font-weight: 500; }
        .option-input { padding: 6px 8px; font-size: 11px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); }
        .option-input:focus { outline: none; border-color: var(--accent-primary); }
        .age-range { display: flex; align-items: center; gap: 4px; }
        .age-range select { flex: 1; }
        .age-range span { color: var(--text-muted); font-size: 11px; }
        .btn { padding: 10px 20px; font-size: 12px; font-weight: 500; border: none; border-radius: 4px; cursor: pointer; background: var(--accent-primary); color: white; transition: background-color 0.2s, color 0.2s, border-color 0.2s; }
        .btn:hover { background: var(--accent-secondary); }
        .btn-secondary { background: var(--bg-secondary); border: 1px solid var(--border-color); color: var(--text-secondary); }
        .btn-secondary:hover { border-color: var(--accent-primary); color: var(--accent-primary); }
        .action-buttons { display: flex; gap: 8px; flex-wrap: wrap; }
        .result-box { background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: 6px; padding: 12px; margin-top: 10px; cursor: pointer; }
        .result-box:hover { border-color: var(--accent-primary); }
        .result-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
        .result-item { padding: 8px; background: var(--bg-tertiary); border-radius: 4px; }
        .result-label { font-size: 10px; color: var(--text-muted); margin-bottom: 4px; }
        .result-value { font-size: 13px; color: var(--text-primary); font-weight: 500; }
        .result-value.highlight { color: var(--accent-primary); }
        .idcard-display { font-size: 18px; font-weight: 600; color: var(--text-primary); text-align: center; padding: 15px; background: linear-gradient(135deg, var(--bg-secondary), var(--bg-tertiary)); border-radius: 6px; font-family: var(--font-mono); letter-spacing: 2px; }
        .valid-badge { display: inline-block; padding: 4px 10px; border-radius: 12px; font-size: 11px; font-weight: 500; }
        .valid-badge.valid { background: #d4edda; color: #155724; }
        .valid-badge.invalid { background: #f8d7da; color: #721c24; }
        .parse-input { width: 100%; padding: 10px; font-size: 14px; font-family: var(--font-mono); border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-secondary); color: var(--text-primary); text-align: center; letter-spacing: 2px; }
        .parse-input:focus { outline: none; border-color: var(--accent-primary); }
      </style>
      
      <div class="idcard-container">
        <div class="idcard-section">
          <div class="tab-buttons">
            <button class="tab-btn active" onclick="IdCardTool.setMode('generate')" id="mode-generate">生成身份证</button>
            <button class="tab-btn" onclick="IdCardTool.setMode('parse')" id="mode-parse">解析验证</button>
          </div>
          
          <div id="generatePanel">
            <div class="options-grid">
              <div class="option-group">
                <label class="option-label">省份</label>
                <select class="option-input" id="provinceSelect">
                  <option value="">随机</option>
                  ${Object.entries(IdCardTool.provinces).map(([code, name]) => 
                    `<option value="${code}">${name}</option>`
                  ).join('')}
                </select>
              </div>
              <div class="option-group">
                <label class="option-label">出生年份</label>
                <select class="option-input" id="yearSelect">
                  <option value="">随机</option>
                  ${Array.from({length: 121}, (_, i) => currentYear - i).map(y => 
                    `<option value="${y}">${y}年</option>`
                  ).join('')}
                </select>
              </div>
              <div class="option-group">
                <label class="option-label">性别</label>
                <select class="option-input" id="genderSelect">
                  <option value="">随机</option>
                  <option value="male">男</option>
                  <option value="female">女</option>
                </select>
              </div>
              <div class="option-group" style="grid-column: span 2;">
                <label class="option-label">年龄范围 (优先于年份选择)</label>
                <div class="age-range">
                  <select class="option-input" id="minAgeSelect">
                    <option value="">最小年龄</option>
                    ${ageOptions.map(a => `<option value="${a}">${a}岁</option>`).join('')}
                  </select>
                  <span>至</span>
                  <select class="option-input" id="maxAgeSelect">
                    <option value="">最大年龄</option>
                    ${ageOptions.map(a => `<option value="${a}">${a}岁</option>`).join('')}
                  </select>
                </div>
              </div>
            </div>
            
            <div class="action-buttons">
              <button class="btn" onclick="IdCardTool.generate()">生成身份证</button>
              <button class="btn btn-secondary" onclick="IdCardTool.generateMultiple()">批量生成(5个)</button>
            </div>
          </div>
          
          <div id="parsePanel" style="display: none;">
            <input type="text" class="parse-input" id="idcardInput" placeholder="请输入18位身份证号码" maxlength="18">
            <div class="action-buttons" style="margin-top: 10px;">
              <button class="btn" onclick="IdCardTool.parse()">解析验证</button>
              <button class="btn btn-secondary" onclick="IdCardTool.clear()">清空</button>
            </div>
          </div>
        </div>
        
        <div class="idcard-section">
          <div class="section-title"><span>📊</span><span>结果</span></div>
          <div id="resultArea">
            <div style="color: var(--text-muted); font-size: 12px; text-align: center; padding: 20px;">选择模式后开始操作</div>
          </div>
        </div>
      </div>
    `;
  }
  
  static currentMode = 'generate';
  
  static setMode(mode) {
    document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));
    document.getElementById('mode-' + mode).classList.add('active');
    document.getElementById('generatePanel').style.display = mode === 'generate' ? 'block' : 'none';
    document.getElementById('parsePanel').style.display = mode === 'parse' ? 'block' : 'none';
    IdCardTool.currentMode = mode;
    document.getElementById('resultArea').innerHTML = '<div style="color: var(--text-muted); font-size: 12px; text-align: center; padding: 20px;">选择模式后开始操作</div>';
  }
  
  static generate() {
    const idcard = IdCardTool.generateOne();
    if (idcard) {
      IdCardTool.displayResult(idcard);
    }
  }
  
  static generateMultiple() {
    const results = [];
    for (let i = 0; i < 5; i++) {
      const idcard = IdCardTool.generateOne();
      if (idcard) {
        results.push(idcard);
      }
    }
    
    if (results.length === 0) return;
    
    document.getElementById('resultArea').innerHTML = `
      <div style="display: grid; gap: 8px;">
        ${results.map(id => `
          <div class="result-box" onclick="IdCardTool.copyToClipboard('${id.number}')">
            <div class="idcard-display">${id.number}</div>
            <div class="result-grid" style="margin-top: 10px;">
              <div class="result-item">
                <div class="result-label">省份</div>
                <div class="result-value">${id.province}</div>
              </div>
              <div class="result-item">
                <div class="result-label">出生日期</div>
                <div class="result-value">${id.birthday}</div>
              </div>
              <div class="result-item">
                <div class="result-label">性别</div>
                <div class="result-value">${id.gender}</div>
              </div>
              <div class="result-item">
                <div class="result-label">年龄</div>
                <div class="result-value">${id.age}岁</div>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }
  
  static generateOne() {
    const today = new Date();
    
    let provinceCode = document.getElementById('provinceSelect').value;
    if (!provinceCode) {
      const codes = Object.keys(IdCardTool.provinces);
      provinceCode = codes[Math.floor(Math.random() * codes.length)];
    }
    
    const cityCode = String(Math.floor(Math.random() * 90) + 10).padStart(2, '0');
    const districtCode = String(Math.floor(Math.random() * 90) + 10).padStart(2, '0');
    
    const yearSelect = document.getElementById('yearSelect').value;
    const minAgeValue = document.getElementById('minAgeSelect').value;
    const maxAgeValue = document.getElementById('maxAgeSelect').value;
    
    let birthDate;
    
    const hasMinAge = minAgeValue !== '' && !isNaN(parseInt(minAgeValue));
    const hasMaxAge = maxAgeValue !== '' && !isNaN(parseInt(maxAgeValue));
    
    if (hasMinAge || hasMaxAge) {
      let minAge = hasMinAge ? parseInt(minAgeValue) : 0;
      let maxAge = hasMaxAge ? parseInt(maxAgeValue) : 120;
      
      if (minAge > maxAge) {
        const temp = minAge;
        minAge = maxAge;
        maxAge = temp;
      }
      
      minAge = Math.max(0, Math.min(120, minAge));
      maxAge = Math.max(0, Math.min(120, maxAge));
      
      const targetAge = Math.floor(Math.random() * (maxAge - minAge + 1)) + minAge;
      
      const maxBirthDate = new Date(today);
      maxBirthDate.setFullYear(today.getFullYear() - minAge);
      
      const minBirthDate = new Date(today);
      minBirthDate.setFullYear(today.getFullYear() - maxAge);
      
      const randomTime = minBirthDate.getTime() + Math.random() * (maxBirthDate.getTime() - minBirthDate.getTime());
      birthDate = new Date(randomTime);
      
    } else if (yearSelect !== '' && !isNaN(parseInt(yearSelect))) {
      const targetYear = parseInt(yearSelect);
      
      const startOfYear = new Date(targetYear, 0, 1);
      const endOfYear = new Date(targetYear, 11, 31);
      
      const latestDate = new Date(Math.min(endOfYear.getTime(), today.getTime()));
      
      const randomTime = startOfYear.getTime() + Math.random() * (latestDate.getTime() - startOfYear.getTime());
      birthDate = new Date(randomTime);
      
    } else {
      const randomAge = Math.floor(Math.random() * 60) + 18;
      const maxBirthDate = new Date(today);
      maxBirthDate.setFullYear(today.getFullYear() - randomAge);
      
      const minBirthDate = new Date(today);
      minBirthDate.setFullYear(today.getFullYear() - randomAge - 1);
      
      const randomTime = minBirthDate.getTime() + Math.random() * (maxBirthDate.getTime() - minBirthDate.getTime());
      birthDate = new Date(randomTime);
    }
    
    const yearStr = String(birthDate.getFullYear()).padStart(4, '0');
    const monthStr = String(birthDate.getMonth() + 1).padStart(2, '0');
    const dayStr = String(birthDate.getDate()).padStart(2, '0');
    
    let gender = document.getElementById('genderSelect').value;
    if (!gender) {
      gender = Math.random() > 0.5 ? 'male' : 'female';
    }
    
    let sequence = Math.floor(Math.random() * 99) * 2;
    if (gender === 'male') sequence += 1;
    const sequenceStr = String(sequence).padStart(3, '0');
    
    const base = provinceCode + cityCode + districtCode + yearStr + monthStr + dayStr + sequenceStr;
    const checkCode = IdCardTool.calculateCheckCode(base);
    const number = base + checkCode;
    
    return IdCardTool.parseNumber(number);
  }
  
  static calculateCheckCode(base) {
    let sum = 0;
    for (let i = 0; i < 17; i++) {
      sum += parseInt(base[i], 10) * IdCardTool.weightFactors[i];
    }
    return IdCardTool.checkCodes[sum % 11];
  }
  
  static parse() {
    const input = document.getElementById('idcardInput').value.trim().toUpperCase();
    
    if (input.length !== 18) {
      document.getElementById('resultArea').innerHTML = `
        <div class="result-box" style="text-align: center;">
          <span class="valid-badge invalid">格式错误</span>
          <p style="margin-top: 10px; color: var(--text-muted); font-size: 12px;">身份证号必须为18位</p>
        </div>
      `;
      return;
    }
    
    const result = IdCardTool.parseNumber(input);
    
    if (!result.valid) {
      document.getElementById('resultArea').innerHTML = `
        <div class="result-box" style="text-align: center;">
          <span class="valid-badge invalid">验证失败</span>
          <p style="margin-top: 10px; color: var(--text-muted); font-size: 12px;">${result.error}</p>
        </div>
      `;
      return;
    }
    
    IdCardTool.displayResult(result);
  }
  
  static parseNumber(number) {
    const result = { number, valid: true };
    
    const provinceCode = number.substring(0, 2);
    result.province = IdCardTool.provinces[provinceCode] || '未知省份';
    
    const yearStr = number.substring(6, 10);
    const monthStr = number.substring(10, 12);
    const dayStr = number.substring(12, 14);
    
    result.birthday = `${yearStr}-${monthStr}-${dayStr}`;
    
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStr, 10);
    const day = parseInt(dayStr, 10);
    
    const birthDate = new Date(year, month - 1, day);
    const today = new Date();
    
    result.age = today.getFullYear() - birthDate.getFullYear();
    const monthDiff = today.getMonth() - birthDate.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
      result.age--;
    }
    
    const genderCode = parseInt(number.substring(16, 17), 10);
    result.gender = genderCode % 2 === 1 ? '男' : '女';
    
    return result;
  }
  
  static displayResult(result) {
    document.getElementById('resultArea').innerHTML = `
      <div class="result-box" onclick="IdCardTool.copyToClipboard('${result.number}')">
        <div style="text-align: center; margin-bottom: 10px;">
          <span class="valid-badge valid">✓ 有效</span>
        </div>
        <div class="idcard-display">${result.number}</div>
        <div class="result-grid" style="margin-top: 10px;">
          <div class="result-item">
            <div class="result-label">省份</div>
            <div class="result-value">${result.province}</div>
          </div>
          <div class="result-item">
            <div class="result-label">出生日期</div>
            <div class="result-value">${result.birthday}</div>
          </div>
          <div class="result-item">
            <div class="result-label">性别</div>
            <div class="result-value">${result.gender}</div>
          </div>
          <div class="result-item">
            <div class="result-label">年龄</div>
            <div class="result-value highlight">${result.age}岁</div>
          </div>
        </div>
        <div style="text-align: center; margin-top: 10px; font-size: 11px; color: var(--text-muted);">点击可复制</div>
      </div>
    `;
  }
  
  static copyToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => {
      const toast = document.createElement('div');
      toast.textContent = '已复制: ' + text;
      toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:var(--accent-primary);color:white;padding:8px 16px;border-radius:4px;font-size:12px;z-index:9999;';
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), 1500);
    });
  }
  
  static clear() {
    document.getElementById('idcardInput').value = '';
    document.getElementById('resultArea').innerHTML = '<div style="color: var(--text-muted); font-size: 12px; text-align: center; padding: 20px;">输入身份证号后点击解析</div>';
  }
  
  init() {}
}

ToolsRegistry.register(new IdCardTool());
